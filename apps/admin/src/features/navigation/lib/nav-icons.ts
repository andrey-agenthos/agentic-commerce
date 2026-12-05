import {
  Award,
  BadgeDollarSign,
  BarChart3,
  Boxes,
  Circle,
  FileBarChart,
  FilePen,
  FileText,
  FolderTree,
  Gift,
  Heart,
  House,
  Image,
  Layers,
  Megaphone,
  Menu,
  Package,
  Pin,
  Puzzle,
  Percent,
  Search,
  Settings,
  Shapes,
  ShieldCheck,
  ShoppingBag,
  ShoppingCart,
  Star,
  Tag,
  Tags,
  Ticket,
  Undo2,
  Users,
  UsersRound,
  Warehouse,
  type LucideIcon,
} from 'lucide-react';

const ICONS: Readonly<Record<string, LucideIcon>> = {
  home: House,
  orders: ShoppingBag,
  draft_orders: FilePen,
  returns: Undo2,
  checkouts: ShoppingCart,
  products: Package,
  categories: FolderTree,
  collections: Layers,
  brands: Tag,
  tags: Tags,
  product_types: Shapes,
  media: Image,
  inventory: Warehouse,
  price_lists: BadgeDollarSign,
  bundles_relations: Boxes,
  customers: Users,
  customer_groups: UsersRound,
  reviews: Star,
  wishlists: Heart,
  gdpr_requests: ShieldCheck,
  campaigns: Megaphone,
  promotions: Percent,
  vouchers: Ticket,
  loyalty: Award,
  gift_cards: Gift,
  seo: Search,
  pages: FileText,
  menus: Menu,
  analytics_overview: BarChart3,
  reports: FileBarChart,
  settings_hub: Settings,
};

/** The icon of a navigation item (the rail shows only icons); unknown keys get a dot. */
export function navIcon(key: string): LucideIcon {
  return ICONS[key] ?? Circle;
}

const SECTION_ICONS: Readonly<Record<string, LucideIcon>> = {
  orders: ShoppingBag,
  catalog: Package,
  customers: Users,
  marketing: Megaphone,
  content: FileText,
  analytics: BarChart3,
  settings: Settings,
  extensions: Puzzle,
  pinned: Pin,
};

/** The icon of a navigation group. */
export function sectionIcon(key: string): LucideIcon {
  return SECTION_ICONS[key] ?? Circle;
}
