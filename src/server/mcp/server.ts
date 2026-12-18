import { Hono } from 'hono';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
  toolCreateOrUpdateLocation,
  toolGetInventorySummary,
  toolInspectLocation,
  toolListLocations,
  toolPlaceItemsInLocation,
  toolUpdateItem,
  toolWhereIsItem,
} from './service.js';

export type McpToolName =
  | 'where_is_item'
  | 'place_items_in_location'
  | 'inspect_location'
  | 'list_locations'
  | 'create_or_update_location'
  | 'update_item'
  | 'inventory_summary';

export interface ToolExecutionOutput {
  text: string;
  data: Record<string, unknown>;
}

export type ToolExecutor = (
  tool: McpToolName,
  args: Record<string, unknown>
) => Promise<ToolExecutionOutput>;

export const directLocalToolExecutor: ToolExecutor = async (tool, args) => {
  switch (tool) {
    case 'where_is_item':
      return toolWhereIsItem(
        args as Parameters<typeof toolWhereIsItem>[0]
      );
    case 'place_items_in_location':
      return toolPlaceItemsInLocation(
        args as Parameters<typeof toolPlaceItemsInLocation>[0]
      );
    case 'inspect_location':
      return toolInspectLocation(
        args as Parameters<typeof toolInspectLocation>[0]
      );
    case 'list_locations':
      return toolListLocations(
        args as Parameters<typeof toolListLocations>[0]
      );
    case 'create_or_update_location':
      return toolCreateOrUpdateLocation(
        args as Parameters<typeof toolCreateOrUpdateLocation>[0]
      );
    case 'update_item':
      return toolUpdateItem(args as Parameters<typeof toolUpdateItem>[0]);
    case 'inventory_summary':
      return toolGetInventorySummary();
    default:
      throw new Error(`Unknown MCP tool: ${String(tool)}`);
  }
};

function formatMcpResult(out: ToolExecutionOutput) {
  return {
    content: [
      {
        type: 'text' as const,
        text: `${out.text}\n\n\`\`\`json\n${JSON.stringify(
          out.data,
          null,
          2
        )}\n\`\`\``,
      },
    ],
  };
}

export function createInventoryMcpServer(
  executor: ToolExecutor = directLocalToolExecutor
): McpServer {
  const server = new McpServer({
    name: 'my-stuff',
    version: '1.0.0',
  });

  server.registerTool(
    'where_is_item',
    {
      title: 'Where Is Item (Search Inventory)',
      description:
        'Find where an item is stored in the house using English or Italian keywords, colloquial descriptions, QR sticker codes, EAN barcodes, or item IDs. Returns matching items with their full storage breadcrumb (e.g. "Study > Closet > Box 2"), loan status, quantity, and notes.',
      inputSchema: {
        query: z
          .string()
          .describe(
            'Item name, English or Italian keyword/description (e.g. "soldering iron", "saldatore", "HDMI adapter"), QR tag code, or item ID. Leave empty to list items matching filter/location.'
          ),
        location: z
          .string()
          .optional()
          .describe(
            'Optional room, closet, or box name/breadcrumb/ID to restrict the search inside.'
          ),
        filter: z
          .enum([
            'all',
            'needs_review',
            'lent_out',
            'low_stock',
            'warranty_expiring',
          ])
          .optional()
          .describe('Optional status filter (defaults to "all").'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe(
            'Maximum number of matching items to return (default 25, up to 500; pass query="" and limit=500 to inspect the full inventory catalog for counting or broad auditing).'
          ),
      },
    },
    async (args) =>
      formatMcpResult(
        await executor('where_is_item', args as Record<string, unknown>)
      )
  );

  server.registerTool(
    'place_items_in_location',
    {
      title: 'Place or Move Items in Location',
      description:
        'Record placing or moving one or more items into a room, closet, drawer, or box (e.g. "I am placing the multimeter and solder wire in Study > Electronics Box"). Moves existing items if found in inventory, or creates new items in that location if missing. Safely reports ambiguity without guessing if multiple items or boxes share the same name.',
      inputSchema: {
        items: z
          .array(z.string())
          .min(1)
          .describe(
            'List of item names, item IDs (itm_...), or sticker/EAN codes to place in the target location.'
          ),
        location: z
          .string()
          .nullable()
          .describe(
            'Target location name, breadcrumb path (e.g. "Study > Closet > Box 3"), sticker code, or location ID (loc_...). Pass null or "unassigned" to unassign.'
          ),
        create_items_if_missing: z
          .boolean()
          .optional()
          .describe(
            'If true (default), automatically creates a new inventory item in the target location when an item does not exist yet.'
          ),
        create_location_if_missing: z
          .boolean()
          .optional()
          .describe(
            'If true (default false), creates the target location (and any missing parent segments in a "Room > Closet > Box" path) if it does not exist yet.'
          ),
        enrich_new_items_with_ai: z
          .boolean()
          .optional()
          .describe(
            'If true (default), generates bilingual English + Italian search keywords for newly created items.'
          ),
        notes: z
          .string()
          .optional()
          .describe('Optional notes to attach to the placed/created item(s).'),
      },
    },
    async (args) =>
      formatMcpResult(
        await executor(
          'place_items_in_location',
          args as Record<string, unknown>
        )
      )
  );

  server.registerTool(
    'inspect_location',
    {
      title: 'Inspect Room, Closet, or Box Contents',
      description:
        'List everything stored inside a specific room, closet, shelf, or box (including sub-boxes by default). Accepts a fuzzy name, breadcrumb path, QR code, or location ID.',
      inputSchema: {
        location: z
          .string()
          .describe(
            'Location name, breadcrumb (e.g. "Bedroom > Wardrobe"), QR sticker code, location ID, or "unassigned".'
          ),
        include_nested: z
          .boolean()
          .optional()
          .describe(
            'If true (default), includes items inside nested child boxes/shelves.'
          ),
      },
    },
    async (args) =>
      formatMcpResult(
        await executor('inspect_location', args as Record<string, unknown>)
      )
  );

  server.registerTool(
    'list_locations',
    {
      title: 'List All Storage Locations Tree',
      description:
        'List the hierarchy of houses, rooms, closets, shelves, and boxes in My Stuff along with their icons, IDs, and item counts.',
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe('Optional filter substring for location names/paths.'),
      },
    },
    async (args) =>
      formatMcpResult(
        await executor('list_locations', (args || {}) as Record<string, unknown>)
      )
  );

  server.registerTool(
    'create_or_update_location',
    {
      title: 'Create or Update Storage Location',
      description:
        'Create a new room, closet, shelf, or box (or rename/move/change the icon of an existing location). Supports path creation like "Study > Closet > Cables Box".',
      inputSchema: {
        existing_location: z
          .string()
          .optional()
          .describe(
            'Set ONLY when updating/renaming/moving an existing location (pass its ID, tag code, or current name/breadcrumb). Omit when creating a new location.'
          ),
        name: z
          .string()
          .optional()
          .describe(
            'Name for the new location (or new name when renaming). Supports full paths like "Study > Closet > Box 4".'
          ),
        parent: z
          .string()
          .nullable()
          .optional()
          .describe(
            'Optional parent location name, breadcrumb, or ID (pass null or "root" for top-level).'
          ),
        icon: z
          .enum([
            'folder',
            'house',
            'room',
            'closet',
            'bedside',
            'drawers',
            'shelf',
            'box',
            'bin',
            'toolbox',
            'kitchen',
            'bathroom',
            'bedroom',
            'living',
            'garage',
            'bag',
          ])
          .optional()
          .describe('Optional visual icon for the location.'),
        description: z
          .string()
          .optional()
          .describe('Short description (e.g. "Top left shelf behind winter coats").'),
        notes: z.string().optional().describe('Optional Markdown notes.'),
        tag_codes: z
          .array(z.string())
          .optional()
          .describe('Optional physical QR/NFC sticker codes attached to this box/closet.'),
      },
    },
    async (args) =>
      formatMcpResult(
        await executor(
          'create_or_update_location',
          args as Record<string, unknown>
        )
      )
  );

  server.registerTool(
    'update_item',
    {
      title: 'Update Item Details, Status, or Lending',
      description:
        'Update an existing item: mark it lent out to someone (or returned/available), rename it, move it, update notes, quantity, or price.',
      inputSchema: {
        item: z
          .string()
          .describe('Existing item ID (itm_...), tag/EAN code, or item name.'),
        new_name: z.string().optional().describe('New title if renaming the item.'),
        location: z
          .string()
          .nullable()
          .optional()
          .describe('New storage location name/breadcrumb/ID (or null to unassign).'),
        status: z
          .enum([
            'available',
            'in_use',
            'lent_out',
            'in_repair',
            'missing',
            'disposed',
          ])
          .optional()
          .describe('Updated status (e.g. "lent_out" or "available").'),
        loaned_to: z
          .string()
          .nullable()
          .optional()
          .describe('Borrower name if lending the item out (automatically sets status to lent_out if status omitted).'),
        loan_note: z
          .string()
          .nullable()
          .optional()
          .describe('Optional lending note or return date.'),
        quantity: z.number().optional().describe('Updated unit count.'),
        unit: z.string().optional().describe('Unit label (e.g. pcs, m, boxes).'),
        notes: z
          .string()
          .optional()
          .describe('Replaces item Markdown notes completely.'),
        append_notes: z
          .string()
          .optional()
          .describe('Appends a line to existing item Markdown notes.'),
        purchase_price: z.number().nullable().optional(),
        estimated_price: z.number().nullable().optional(),
        needs_review: z.boolean().optional(),
        refresh_keywords: z
          .boolean()
          .optional()
          .describe('If true, regenerates bilingual EN/IT search keywords from title & notes.'),
      },
    },
    async (args) =>
      formatMcpResult(
        await executor('update_item', args as Record<string, unknown>)
      )
  );

  server.registerTool(
    'inventory_summary',
    {
      title: 'Inventory Summary & Lent/Unassigned Status',
      description:
        'Get overall My Stuff vault statistics, items currently lent out, unassigned items, and items needing review.',
      inputSchema: {},
    },
    async () => formatMcpResult(await executor('inventory_summary', {}))
  );

  return server;
}

export const mcpRouter = new Hono();

mcpRouter.all('*', async (c) => {
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  const mcpServer = createInventoryMcpServer(directLocalToolExecutor);
  await mcpServer.connect(transport);
  return transport.handleRequest(c.req.raw);
});
