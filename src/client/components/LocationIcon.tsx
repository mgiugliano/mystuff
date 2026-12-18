import React from 'react';
import {
  Archive,
  Bath,
  BedDouble,
  Box,
  DoorOpen,
  Folder,
  FolderOpen,
  House,
  Luggage,
  Sofa,
  Utensils,
  Warehouse,
  Wrench,
} from 'lucide-react';
import type { LocationIconKey } from '../../shared/types';

export interface LocationIconOption {
  key: LocationIconKey;
  label: string;
}

export const LOCATION_ICON_OPTIONS: LocationIconOption[] = [
  { key: 'folder', label: 'Folder' },
  { key: 'house', label: 'House' },
  { key: 'room', label: 'Room' },
  { key: 'closet', label: 'Closet' },
  { key: 'bedside', label: 'Bedside' },
  { key: 'drawers', label: 'Drawers' },
  { key: 'shelf', label: 'Shelf' },
  { key: 'box', label: 'Box' },
  { key: 'bin', label: 'Storage Bin' },
  { key: 'toolbox', label: 'Toolbox' },
  { key: 'kitchen', label: 'Kitchen' },
  { key: 'bathroom', label: 'Bathroom' },
  { key: 'bedroom', label: 'Bedroom' },
  { key: 'living', label: 'Living Room' },
  { key: 'garage', label: 'Garage' },
  { key: 'bag', label: 'Bag / Case' },
];

export function guessLocationIconFromName(name: string): LocationIconKey {
  const n = name.toLowerCase();
  if (/\b(house|home|apartment|flat|casa|appartamento)\b/.test(n)) return 'house';
  if (/\b(bedside|nightstand|comodino|comodini)\b/.test(n)) return 'bedside';
  if (/\b(closet|wardrobe|armoire|cupboard|cabinet|armadio|anta|stipetto)\b/.test(n))
    return 'closet';
  if (/\b(drawer|drawers|dresser|chest|cassetto|cassetti|cassettiera)\b/.test(n))
    return 'drawers';
  if (/\b(shelf|shelves|rack|bookcase|bookshelf|scaffale|mensola|libreria)\b/.test(n))
    return 'shelf';
  if (/\b(toolbox|tool box|tools|cassetta attrezzi|attrezzi)\b/.test(n))
    return 'toolbox';
  if (/\b(box|carton|crate|pack|scatola|scatolone)\b/.test(n)) return 'box';
  if (/\b(bin|tote|container|tub|contenitore|cesta)\b/.test(n)) return 'bin';
  if (/\b(kitchen|pantry|fridge|cucina|dispensa)\b/.test(n)) return 'kitchen';
  if (/\b(bath|bathroom|sink|wc|shower|bagno|lavandino|lavabo)\b/.test(n))
    return 'bathroom';
  if (/\b(bedroom|bed|camera|letto)\b/.test(n)) return 'bedroom';
  if (/\b(living|lounge|sofa|salotto|soggiorno)\b/.test(n)) return 'living';
  if (/\b(garage|cellar|basement|attic|shed|cantina|soffitta|box auto)\b/.test(n))
    return 'garage';
  if (/\b(bag|backpack|suitcase|luggage|case|zaino|valigia|borsa)\b/.test(n))
    return 'bag';
  if (/\b(room|study|office|hall|stanza|studio|ingresso|corridoio)\b/.test(n))
    return 'room';
  return 'folder';
}

export const LocationIcon: React.FC<{
  icon?: LocationIconKey;
  isOpen?: boolean;
  className?: string;
}> = ({ icon = 'folder', isOpen = false, className = 'w-5 h-5 text-amber-400' }) => {
  switch (icon) {
    case 'house':
      return <House className={className} />;
    case 'room':
      return <DoorOpen className={className} />;
    case 'closet':
      // Custom Lucide-matched two-door wardrobe / closet SVG
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={className}
        >
          <rect x="4" y="2" width="16" height="19" rx="2" />
          <line x1="12" y1="2" x2="12" y2="21" />
          <line x1="9.5" y1="10.5" x2="9.5" y2="12.5" />
          <line x1="14.5" y1="10.5" x2="14.5" y2="12.5" />
          <line x1="6" y1="21" x2="6" y2="22.5" />
          <line x1="18" y1="21" x2="18" y2="22.5" />
        </svg>
      );
    case 'bedside':
      // Custom Lucide-matched bedside nightstand with two drawers & legs SVG
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={className}
        >
          <path d="M9 3h6l1 3H8l1-3Z" />
          <line x1="12" y1="6" x2="12" y2="8" />
          <rect x="4" y="8" width="16" height="11" rx="2" />
          <line x1="4" y1="13.5" x2="20" y2="13.5" />
          <line x1="11" y1="10.75" x2="13" y2="10.75" />
          <line x1="11" y1="16.25" x2="13" y2="16.25" />
          <line x1="6" y1="19" x2="6" y2="21.5" />
          <line x1="18" y1="19" x2="18" y2="21.5" />
        </svg>
      );
    case 'drawers':
      // Custom Lucide-matched 3-drawer chest SVG
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={className}
        >
          <rect x="4" y="3" width="16" height="18" rx="2" />
          <line x1="4" y1="9" x2="20" y2="9" />
          <line x1="4" y1="15" x2="20" y2="15" />
          <line x1="10.5" y1="6" x2="13.5" y2="6" />
          <line x1="10.5" y1="12" x2="13.5" y2="12" />
          <line x1="10.5" y1="18" x2="13.5" y2="18" />
        </svg>
      );
    case 'shelf':
      // Custom Lucide-matched shelving unit SVG
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={className}
        >
          <line x1="4" y1="3" x2="4" y2="21" />
          <line x1="20" y1="3" x2="20" y2="21" />
          <line x1="4" y1="5" x2="20" y2="5" />
          <line x1="4" y1="12" x2="20" y2="12" />
          <line x1="4" y1="19" x2="20" y2="19" />
          <rect x="7" y="7.5" width="3" height="4.5" />
          <rect x="13" y="14" width="4" height="5" />
        </svg>
      );
    case 'box':
      return <Box className={className} />;
    case 'bin':
      return <Archive className={className} />;
    case 'toolbox':
      return <Wrench className={className} />;
    case 'kitchen':
      return <Utensils className={className} />;
    case 'bathroom':
      return <Bath className={className} />;
    case 'bedroom':
      return <BedDouble className={className} />;
    case 'living':
      return <Sofa className={className} />;
    case 'garage':
      return <Warehouse className={className} />;
    case 'bag':
      return <Luggage className={className} />;
    case 'folder':
    default:
      return isOpen ? (
        <FolderOpen className={className} />
      ) : (
        <Folder className={className} />
      );
  }
};
