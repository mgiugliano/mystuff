import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

async function startMockOmlxServer(): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const ch of req) chunks.push(ch as Buffer);
    const bodyStr = Buffer.concat(chunks).toString('utf8');

    res.setHeader('Content-Type', 'application/json');

    if (req.method === 'GET' && req.url === '/v1/models') {
      res.end(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'mlx-community/Qwen2.5-VL-7B-Instruct-4bit' },
            { id: 'mlx-community/bge-m3' },
          ],
        })
      );
      return;
    }

    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const reqJson = JSON.parse(bodyStr || '{}') as {
        messages?: Array<{ content?: unknown }>;
      };
      const rawContent = reqJson.messages?.[0]?.content;
      const promptText =
        typeof rawContent === 'string'
          ? rawContent
          : JSON.stringify(rawContent || '');

      if (promptText.includes('You are "My Stuff AI"')) {
        const itmMatches = Array.from(
          promptText.matchAll(/\b(itm_[a-z0-9]+)\b/g)
        ).map((m) => m[1]);
        const locMatches = Array.from(
          promptText.matchAll(/\b(loc_[a-z0-9]+)\b/g)
        ).map((m) => m[1]);
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    answer: `You have ${new Set(itmMatches).size} items in your catalog, including the Fluke 115 Digital Multimeter stored in Home › Study › Electronics Box.`,
                    matched_item_ids: itmMatches.slice(0, 2),
                    matched_location_ids: locMatches.slice(0, 1),
                    proposed_move: promptText.includes('Move multimeter')
                      ? {
                          item_ids: itmMatches.slice(0, 1),
                          target_location_id: locMatches[0] || null,
                        }
                      : null,
                  }),
                },
              },
            ],
          })
        );
        return;
      }

      if (promptText.includes('inventory appraiser')) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    estimated_price: 24.5,
                    currency: 'EUR',
                    confidence: 'medium',
                    price_note: 'Typical EU retail ~22-27 EUR',
                  }),
                },
              },
            ],
          })
        );
        return;
      }

      if (promptText.includes('taxonomy assistant')) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    noun_cloud: [
                      'digital multimeter',
                      'voltmeter',
                      'ohmmeter',
                      'voltage tester',
                      'multimetro digitale',
                      'tester tensione',
                      'misuratore corrente',
                      'strumento elettronica',
                    ],
                  }),
                },
              },
            ],
          })
        );
        return;
      }

      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  name: 'Phillips #2 Screwdriver',
                  description: 'Magnetic crosshead PH2 workshop screwdriver',
                  noun_cloud: [
                    'phillips screwdriver',
                    'crosshead tool',
                    'star screwdriver',
                    'ph2 driver',
                    'cacciavite a stella',
                    'cacciavite a croce',
                    'giravite phillips',
                    'attrezzo per viti',
                  ],
                  purchase_vendor: 'Ferramenta Rossi',
                  purchase_price: 8.5,
                  purchase_currency: 'EUR',
                  purchase_date: '2026-11-10',
                  warranty_until: '2028-11-10',
                  quantity: 1,
                  unit: 'pcs',
                }),
              },
            },
          ],
        })
      );
      return;
    }

    if (req.method === 'POST' && req.url === '/v1/embeddings') {
      const parsed = JSON.parse(bodyStr || '{}') as { input?: string };
      const text = (parsed.input || '').toLowerCase();
      // Deterministic semantic mock vector: tool-related inputs align strongly along dim 0-2,
      // plumbing-related inputs align along dim 3-5
      const isTool =
        /screwdriver|crosshead|phillips|flathead|cacciavite|giravite|tool|viti|star/.test(
          text
        );
      const isPlumbing = /teflon|ptfe|pipe|sink|idraulico|tubi/.test(text);
      const vec = [
        isTool ? 0.95 : 0.05,
        isTool ? 0.85 : 0.02,
        0.1,
        isPlumbing ? 0.95 : 0.03,
        isPlumbing ? 0.85 : 0.01,
        0.1,
        0.05,
        0.05,
      ];
      res.end(
        JSON.stringify({
          data: [{ embedding: vec }],
        })
      );
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      ),
  };
}

async function runVerification() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mystuff-verify-'));
  const vaultDir = path.join(tmpRoot, 'portable-vault');
  const cacheDir = path.join(tmpRoot, 'external-cache');

  process.env.MYSTUFF_VAULT_PATH = vaultDir;
  process.env.MYSTUFF_CACHE_DIR = cacheDir;
  process.env.MYSTUFF_PIN = '4321';
  process.env.HOST = '127.0.0.1';
  process.env.PORT = '0';

  const mockOmlx = await startMockOmlxServer();

  const { bootServer } = await import('../src/server/index.js');
  const { stopVaultWatcher } = await import('../src/server/vault/watcher.js');

  const { server } = await bootServer();
  const addr = server.address() as { port: number };
  const apiBase = `http://127.0.0.1:${addr.port}`;

  try {
    console.log('1. Verifying PIN authentication protection...');
    const unauthRes = await fetch(`${apiBase}/api/locations`);
    assert.equal(unauthRes.status, 401, 'Unauthenticated API call must return 401');

    const badLogin = await fetch(`${apiBase}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '0000' }),
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await fetch(`${apiBase}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '4321' }),
    });
    assert.equal(goodLogin.status, 200);
    const cookie = goodLogin.headers.get('set-cookie');
    assert.ok(cookie && cookie.includes('mystuff_session='), 'Session cookie must be issued');

    const authedFetch = (urlPath: string, init?: RequestInit) =>
      fetch(`${apiBase}${urlPath}`, {
        ...init,
        headers: {
          Cookie: cookie.split(';')[0],
          ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
          ...(init?.headers || {}),
        },
      });

    console.log('2. Configuring local/Tailscale oMLX AI provider...');
    const putSettings = await authedFetch('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        publicUrl: 'https://macbook.tail99.ts.net',
        ai: {
          visionProvider: 'openai-compat',
          openaiCompatBaseUrl: mockOmlx.baseUrl,
          openaiCompatVisionModel: 'mlx-community/Qwen2.5-VL-7B-Instruct-4bit',
          embeddingProvider: 'openai-compat',
          openaiCompatEmbeddingBaseUrl: mockOmlx.baseUrl,
          openaiCompatEmbeddingModel: 'mlx-community/bge-m3',
        },
      }),
    });
    assert.equal(putSettings.status, 200);

    const testVision = await (
      await authedFetch('/api/ai/test', {
        method: 'POST',
        body: JSON.stringify({ target: 'vision' }),
      })
    ).json();
    assert.equal(testVision.ok, true);
    assert.equal(testVision.models.length, 2);

    console.log('3. Creating 3-level hierarchical locations & verifying portable .md files...');
    const home = (
      await (
        await authedFetch('/api/locations', {
          method: 'POST',
          body: JSON.stringify({ name: 'Home' }),
        })
      ).json()
    ).location;
    const garage = (
      await (
        await authedFetch('/api/locations', {
          method: 'POST',
          body: JSON.stringify({ name: 'Garage', parent_id: home.id }),
        })
      ).json()
    ).location;
    const toolbox = (
      await (
        await authedFetch('/api/locations', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Red Toolbox',
            parent_id: garage.id,
            description: 'Metal drawer toolbox on workbench',
          }),
        })
      ).json()
    ).location;
    assert.equal(toolbox.breadcrumb, 'Home > Garage > Red Toolbox');

    const kitchen = (
      await (
        await authedFetch('/api/locations', {
          method: 'POST',
          body: JSON.stringify({ name: 'Kitchen', parent_id: home.id }),
        })
      ).json()
    ).location;
    const grayCloset = (
      await (
        await authedFetch('/api/locations', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Gray Closet',
            parent_id: kitchen.id,
            description: 'Tall gray pantry & utility closet',
          }),
        })
      ).json()
    ).location;

    // Verify no SQLite files exist inside vaultDir (Dropbox safety!)
    const vaultRootEntries = fs.readdirSync(vaultDir);
    assert.ok(
      !vaultRootEntries.some((f) => f.includes('sqlite')),
      'Vault folder must stay free of SQLite binary files'
    );

    console.log('4. Testing AI item extraction, storage, bilingual search & thematic suggestions...');
    const aiRes = await (
      await authedFetch('/api/ai/analyze-item', {
        method: 'POST',
        body: JSON.stringify({
          images: [{ mimeType: 'image/webp', base64: 'UklGRg==' }],
        }),
      })
    ).json();
    assert.equal(aiRes.result.name, 'Phillips #2 Screwdriver');
    assert.ok(aiRes.result.noun_cloud.includes('cacciavite a stella'));

    const screwdriver = (
      await (
        await authedFetch('/api/items', {
          method: 'POST',
          body: JSON.stringify({
            name: aiRes.result.name,
            location_id: toolbox.id,
            noun_cloud: aiRes.result.noun_cloud,
            purchase_vendor: aiRes.result.purchase_vendor,
            purchase_price: aiRes.result.purchase_price,
            purchase_currency: 'EUR',
            purchase_date: aiRes.result.purchase_date,
            warranty_until: aiRes.result.warranty_until,
            quantity: 2,
            min_quantity: 2,
            notes: aiRes.result.description,
          }),
        })
      ).json()
    ).item;

    // Wait briefly for async embedding to complete
    await new Promise((r) => setTimeout(r, 150));

    // Search using Italian synonym not in English title!
    const itSearch = await (
      await authedFetch('/api/items?q=' + encodeURIComponent('cacciavite a stella'))
    ).json();
    assert.equal(itSearch.items.length, 1);
    assert.equal(itSearch.items[0].id, screwdriver.id);

    // Search using English colloquialism
    const enSearch = await (
      await authedFetch('/api/items?q=' + encodeURIComponent('crosshead tool'))
    ).json();
    assert.equal(enSearch.items[0].id, screwdriver.id);

    // Thematic location suggestion for a Flathead Screwdriver -> must suggest Red Toolbox!
    const suggestRes = await (
      await authedFetch('/api/ai/suggest-location', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Flathead Screwdriver',
          noun_cloud: ['cacciavite piatto', 'slotted driver'],
        }),
      })
    ).json();
    assert.ok(suggestRes.suggestions.length >= 1);
    assert.equal(suggestRes.suggestions[0].location.id, toolbox.id);

    console.log('5. Verifying bidirectional Obsidian / Zen Notes Markdown live sync...');
    const itemMdPath = path.join(vaultDir, 'Items', screwdriver.md_filename);
    assert.ok(fs.existsSync(itemMdPath), 'Item Markdown note must exist on disk');
    const originalMd = fs.readFileSync(itemMdPath, 'utf8');
    assert.ok(
      originalMd.includes('../Locations/'),
      'Item note must contain relative Markdown link to Location'
    );

    // Simulate user editing frontmatter quantity + adding Obsidian prose at bottom
    const editedInObsidian = originalMd
      .replace('quantity: 2', 'quantity: 5')
      + '\nCustom note typed directly in Obsidian: [[Workshop Project]]!\n';
    fs.writeFileSync(itemMdPath, editedInObsidian, 'utf8');

    // Wait for chokidar watcher debounce (~350ms)
    await new Promise((r) => setTimeout(r, 550));

    const afterExternalEdit = (
      await (await authedFetch(`/api/items/${screwdriver.id}`)).json()
    ).item;
    assert.equal(afterExternalEdit.quantity, 5, 'SQLite must reflect Obsidian frontmatter edit');
    assert.ok(
      afterExternalEdit.notes.includes('Custom note typed directly in Obsidian: [[Workshop Project]]!'),
      'SQLite must capture user Markdown prose added in Obsidian'
    );

    // Now update loan status via API and confirm Obsidian prose is preserved on disk!
    await authedFetch(`/api/items/${screwdriver.id}/quick`, {
      method: 'PATCH',
      body: JSON.stringify({
        status: 'lent_out',
        loaned_to: 'Marco',
      }),
    });
    const mdAfterApiPatch = fs.readFileSync(itemMdPath, 'utf8');
    assert.ok(
      mdAfterApiPatch.includes('Custom note typed directly in Obsidian: [[Workshop Project]]!'),
      'API update must preserve custom user Markdown prose'
    );

    const lentFilter = await (
      await authedFetch('/api/items?filter=lent_out')
    ).json();
    assert.equal(lentFilter.items.length, 1);

    console.log('6. Verifying reparenting, CSV box manifest, QR/NFC sticker assignment & Batch Put-Away...');
    // Reparent Red Toolbox from Garage -> Kitchen
    const movedToolbox = (
      await (
        await authedFetch(`/api/locations/${toolbox.id}`, {
          method: 'PUT',
          body: JSON.stringify({ parent_id: kitchen.id }),
        })
      ).json()
    ).location;
    assert.equal(movedToolbox.breadcrumb, 'Home > Kitchen > Red Toolbox');

    const csvRes = await authedFetch(`/api/locations/${kitchen.id}/manifest.csv`);
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes('Phillips #2 Screwdriver'));
    assert.ok(csvText.includes('8.5'));

    // Generate blank sticker codes & assign MS-0001 to Gray Closet
    const genCodes = await (
      await authedFetch('/api/tags/generate-codes', {
        method: 'POST',
        body: JSON.stringify({ count: 6, prefix: 'MS' }),
      })
    ).json();
    assert.equal(genCodes.codes[0], 'MS-0001');

    const unassignedCheck = await (
      await authedFetch('/api/tags/resolve/MS-0001')
    ).json();
    assert.equal(unassignedCheck.found, false);

    await authedFetch('/api/tags/assign', {
      method: 'POST',
      body: JSON.stringify({
        code: 'MS-0001',
        entityType: 'location',
        entityId: grayCloset.id,
      }),
    });

    // Resolve full Tailscale NFC/QR URL!
    const fullUrlEncoded = encodeURIComponent(
      'https://macbook.tail99.ts.net/t/MS-0001'
    );
    const resolvedCloset = await (
      await authedFetch(`/api/tags/resolve/${fullUrlEncoded}`)
    ).json();
    assert.equal(resolvedCloset.found, true);
    assert.equal(resolvedCloset.entity_type, 'location');
    assert.equal(resolvedCloset.location.id, grayCloset.id);

    // Assign sticker MS-0002 to screwdriver and Batch Put-Away into Gray Closet
    await authedFetch('/api/tags/assign', {
      method: 'POST',
      body: JSON.stringify({
        code: 'MS-0002',
        entityType: 'item',
        entityId: screwdriver.id,
      }),
    });
    const batchMove = await (
      await authedFetch('/api/tags/batch-move', {
        method: 'POST',
        body: JSON.stringify({
          locationId: grayCloset.id,
          codes: ['MS-0002'],
        }),
      })
    ).json();
    assert.equal(batchMove.movedCount, 1);

    const snapshot = await (await authedFetch('/api/sync/snapshot')).json();
    assert.equal(snapshot.items[0].breadcrumb, 'Home > Kitchen > Gray Closet');

    console.log('7. Verifying single-process static PWA & SPA /t/:code route serving...');
    const pwaHtml = await fetch(`${apiBase}/t/MS-0001`);
    assert.equal(pwaHtml.status, 200);
    assert.ok((await pwaHtml.text()).includes('<title>My Stuff</title>'));

    const manifestRes = await fetch(`${apiBase}/manifest.webmanifest`);
    assert.equal(manifestRes.status, 200);

    console.log('8. Verifying Bulk Power-Tools (needs_review, merge, bulk move, text-only keyword revision, cost estimation)...');
    const misclassified = (
      await (
        await authedFetch('/api/items', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Fluke 115 Digital Multimeter',
            location_id: garage.id,
            needs_review: true,
            noun_cloud: ['wrong banana keyword', 'frutta gialla'],
            notes: 'True RMS multimeter',
          }),
        })
      ).json()
    ).item;

    const angleTwo = (
      await (
        await authedFetch('/api/items', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Second angle photo',
            location_id: garage.id,
            needs_review: true,
            notes: 'Back serial sticker: SN-9921',
          }),
        })
      ).json()
    ).item;

    const reviewList = await (
      await authedFetch('/api/items?filter=needs_review')
    ).json();
    assert.equal(reviewList.items.length, 2, 'Needs Review filter must return both bulk drafts');

    // Merge second angle into first item
    const mergedRes = await (
      await authedFetch('/api/items/bulk-action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'merge_into',
          targetItemId: misclassified.id,
          sourceItemId: angleTwo.id,
        }),
      })
    ).json();
    assert.equal(mergedRes.merged, true);
    assert.ok(mergedRes.item.notes.includes('SN-9921'));

    // Text-only keyword revision from corrected title -> purges 'wrong banana keyword'
    const revised = await (
      await authedFetch('/api/ai/revise-keywords', {
        method: 'POST',
        body: JSON.stringify({ itemId: misclassified.id }),
      })
    ).json();
    assert.ok(revised.item.noun_cloud.includes('multimetro digitale'));
    assert.ok(!revised.item.noun_cloud.includes('wrong banana keyword'));

    const multSearch = await (
      await authedFetch('/api/items?q=' + encodeURIComponent('multimetro'))
    ).json();
    assert.ok(multSearch.items.length >= 1);
    assert.equal(multSearch.items[0].id, misclassified.id);

    // Automated cost estimation
    const estRes = await (
      await authedFetch('/api/ai/estimate-value', {
        method: 'POST',
        body: JSON.stringify({ itemId: misclassified.id }),
      })
    ).json();
    assert.equal(estRes.item.estimated_price, 24.5);
    assert.equal(estRes.item.purchase_price, null, 'Estimate must not overwrite real receipt price');

    // Bulk move + approve review
    await authedFetch('/api/items/bulk-action', {
      method: 'POST',
      body: JSON.stringify({
        action: 'move',
        itemIds: [misclassified.id],
        locationId: grayCloset.id,
      }),
    });
    await authedFetch('/api/items/bulk-action', {
      method: 'POST',
      body: JSON.stringify({
        action: 'approve_review',
        itemIds: [misclassified.id],
      }),
    });

    const closetDetail = await (
      await authedFetch(`/api/locations/${grayCloset.id}`)
    ).json();
    // Gray Closet now has Screwdriver (8.50 declared) + Multimeter (24.50 estimated) => 33.00 combined est. total!
    assert.equal(closetDetail.location.total_value_by_currency.EUR, 8.5);
    assert.equal(closetDetail.location.estimated_value_by_currency.EUR, 33);

    console.log('9. Verifying Agent & MCP Server interoperability (Bearer auth, Streamable HTTP /mcp, natural-language placement & lookup)...');
    // Unauthenticated /mcp call must be rejected with 401 when PIN is enabled
    const unauthedMcp = await fetch(`${apiBase}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(unauthedMcp.status, 401, 'Unauthenticated /mcp must return 401 when PIN is enabled');

    const agentTokRes = await (
      await authedFetch('/api/settings/agent-token')
    ).json();
    assert.ok(
      typeof agentTokRes.agentToken === 'string' &&
        agentTokRes.agentToken.startsWith('ms_agent_'),
      'Agent Bearer token must be generated'
    );

    const mcpClient = new Client({
      name: 'mystuff-e2e-verifier',
      version: '1.0.0',
    });
    const mcpTransport = new StreamableHTTPClientTransport(
      new URL(`${apiBase}/mcp`),
      {
        requestInit: {
          headers: {
            Authorization: `Bearer ${agentTokRes.agentToken}`,
          },
        },
      }
    );
    await mcpClient.connect(mcpTransport);

    const toolsList = await mcpClient.listTools();
    const toolNames = toolsList.tools.map((t) => t.name);
    for (const expectedTool of [
      'where_is_item',
      'place_items_in_location',
      'inspect_location',
      'list_locations',
      'create_or_update_location',
      'update_item',
      'inventory_summary',
    ]) {
      assert.ok(
        toolNames.includes(expectedTool),
        `Expected MCP tool ${expectedTool} to be registered`
      );
    }

    // Place an existing item (fuzzy matched!) + a brand-new item into a newly auto-created nested box
    const placeRes = await mcpClient.callTool({
      name: 'place_items_in_location',
      arguments: {
        items: ['Fluke multimeter', 'Winter Cycling Gloves'],
        location: 'Home > Study > Electronics Box',
        create_location_if_missing: true,
        create_items_if_missing: true,
      },
    });
    const placeText =
      (placeRes.content as Array<{ type: string; text?: string }>)[0]?.text ||
      '';
    assert.ok(
      placeText.includes('Moved **Fluke 115 Digital Multimeter**'),
      'Existing multimeter should be fuzzy-matched and moved'
    );
    assert.ok(
      placeText.includes('Added new item **Winter Cycling Gloves**'),
      'New item should be created in target location'
    );

    // Query where_is_item in Italian ("multimetro") and English ("cycling gloves")
    const whereMult = await mcpClient.callTool({
      name: 'where_is_item',
      arguments: { query: 'multimetro' },
    });
    const whereMultText =
      (whereMult.content as Array<{ type: string; text?: string }>)[0]?.text ||
      '';
    assert.ok(
      whereMultText.includes('Home > Study > Electronics Box'),
      'where_is_item("multimetro") must reflect new location breadcrumb'
    );

    const inspectBox = await mcpClient.callTool({
      name: 'inspect_location',
      arguments: { location: 'Electronics Box' },
    });
    const inspectText =
      (inspectBox.content as Array<{ type: string; text?: string }>)[0]?.text ||
      '';
    assert.ok(inspectText.includes('Winter Cycling Gloves'));
    assert.ok(inspectText.includes('Fluke 115 Digital Multimeter'));

    // Mark an item as lent out via update_item
    await mcpClient.callTool({
      name: 'update_item',
      arguments: {
        item: 'Winter Cycling Gloves',
        loaned_to: 'Marco',
        loan_note: 'Weekend ski trip',
      },
    });

    const summaryRes = await mcpClient.callTool({
      name: 'inventory_summary',
      arguments: {},
    });
    const summaryText =
      (summaryRes.content as Array<{ type: string; text?: string }>)[0]?.text ||
      '';
    assert.ok(
      summaryText.includes('Marco'),
      'Inventory summary must list item lent to Marco'
    );

    await mcpClient.close();

    console.log('10. Verifying in-app Natural-Language Ask AI (Gemma 4 Q&A + 1-tap move proposals)...');
    const askQa = await (
      await authedFetch('/api/ai/ask', {
        method: 'POST',
        body: JSON.stringify({
          question: 'Where is my multimeter and how many items do I have?',
        }),
      })
    ).json();
    assert.ok(
      typeof askQa.answer === 'string' &&
        askQa.answer.includes('Fluke 115 Digital Multimeter'),
      'Ask AI must return natural-language answer'
    );
    assert.ok(
      Array.isArray(askQa.matchedItems) && askQa.matchedItems.length >= 1,
      'Ask AI must resolve matched item IDs back to full ItemRecords'
    );
    assert.equal(askQa.proposedMove, null);

    const askMove = await (
      await authedFetch('/api/ai/ask', {
        method: 'POST',
        body: JSON.stringify({
          question: 'Move multimeter to Home',
        }),
      })
    ).json();
    assert.ok(
      askMove.proposedMove && askMove.proposedMove.item_ids.length === 1,
      'Ask AI must return structured 1-tap move proposal when user asks to move an item'
    );

    console.log('\n✅ ALL END-TO-END VERIFICATION CHECKS PASSED!');
  } finally {
    await stopVaultWatcher();
    server.close();
    await mockOmlx.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runVerification().catch((err) => {
  console.error('❌ Verification failed:', err);
  process.exit(1);
});
