export interface UpdateCacheSummary {
  total: number;
  pending: number;
  inFlight: number;
  base: number;
  other: number;
  recovery: number;
  reclaimable: number;
  active: boolean;
  incomplete: boolean;
}
