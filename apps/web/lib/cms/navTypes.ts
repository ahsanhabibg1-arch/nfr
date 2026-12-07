/**
 * Shared navigation types (Batch 04 §F). Plain module — no `server-only` — so
 * both the server navigationService and the client header/footer can import it.
 */
export interface NavLink {
  label: string;
  url: string;
  isExternal: boolean;
  /**
   * Supporting line beneath the label. Only the Quick Access cards render one;
   * header and footer menus omit it.
   *
   * It is on `NavLink` rather than on a Quick-Access-only type because
   * `CANONICAL` is keyed by location and must be able to describe every
   * location's built-in links — including the one whose links carry a
   * description. Without it, quick-access could not be expressed as canonical
   * data, which is exactly why its links were unreachable from the CMS.
   */
  description?: string;
}

export const NAV_LOCATIONS = ['header', 'footer-sections', 'footer-academy', 'quick-access'] as const;
export type NavLocation = (typeof NAV_LOCATIONS)[number];

export interface QuickAccessLink {
  id: string;
  label: string;
  url: string;
  description: string;
  sortOrder: number;
  isExternal: boolean;
}

export interface PublicNavigation {
  header: NavLink[];
  footerSections: NavLink[];
  footerAcademy: NavLink[];
}
