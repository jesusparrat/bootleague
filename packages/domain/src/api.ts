import type { AgendaEvent, Catalog, Channel, Quality, Source, SourceKind, Sport } from "./types.ts";

export type CapabilitiesResponse = {
  ingress: "public" | "admin";
  inviteRedeem: boolean;
  deviceFlow: boolean;
  manualLogin: boolean;
  legacyPairing: false;
  publicOrigin?: string;
};

export type ApiErrorResponse = {
  error: string;
};

export type OkResponse = {
  ok: true;
};

export type OpenSessionRequest = {
  aceId?: string;
  acestreamId?: string;
};

export type SessionResponse = {
  sessionId: string;
  playbackId: string;
  manifestUrl: string;
};

export type SessionTelemetry = {
  status: string | null;
  peers: number | null;
  progress: number | null;
  speedDown: number | null;
};

export type SessionStatResponse = {
  available: boolean;
  stat: SessionTelemetry | null;
};

export type SessionSummary = {
  aceId: string;
  sessionId: string;
  viewers: number;
  expiresIn: number;
};

export type SessionStats = {
  activeSessions: number;
  maxP2PSessions: number;
  maxViewersPerSession: number;
  sessions: SessionSummary[];
};

export type CreateChannelRequest = {
  name: string;
  group?: string | null;
  broadcaster?: string | null;
  aliases?: string[];
  acestreamId: string;
  quality?: Quality | "" | null;
  label?: string | null;
};

export type CreateChannelResponse = {
  catalog: Catalog;
  channel: Channel;
  source: Source;
  createdChannel: boolean;
};

export type UpdateChannelRequest = {
  name?: string;
  group?: string | null;
  broadcaster?: string | null;
  aliases?: string[];
  sports?: Sport[];
};

export type UpdateChannelResponse = {
  catalog: Catalog;
  channel: Channel;
};

export type AddChannelSourceRequest = {
  acestreamId: string;
  quality?: Quality | "" | null;
  label?: string | null;
};

export type AddChannelSourceResponse = {
  catalog: Catalog;
  source: Source;
};

export type UpdateSourceRequest = {
  label?: string | null;
  quality?: Quality | "" | null;
  priority?: number;
};

export type UpdateSourceResponse = {
  catalog: Catalog;
  source: Source;
};

export type ReorderSourcesRequest = {
  sourceIds: string[];
};

export type ReorderSourcesResponse = {
  catalog: Catalog;
};

export type DeleteSourceResponse = {
  catalog: Catalog;
};

export type ReportSourceHealthRequest = {
  ok: boolean;
  at?: string;
};

export type ReportSourceHealthResponse = {
  catalog: Catalog;
  source: Source;
};

export type ImportM3uRequest = {
  text: string;
  groups?: string[];
};

export type ImportM3uResponse = {
  catalog: Catalog;
  addedChannels: number;
  addedSources: number;
  skipped: number;
};

export type M3uSourceRefreshStatus = "never" | "ok" | "error";

export type M3uSourceRecord = {
  id: string;
  name: string;
  url: string;
  groups: string[];
  refreshIntervalMinutes: number | null;
  lastRefreshedAt: string | null;
  lastStatus: M3uSourceRefreshStatus;
  lastError: string | null;
  lastAddedChannels: number;
  lastAddedSources: number;
  lastSkipped: number;
  createdAt: string;
  updatedAt: string;
};

export type ListM3uSourcesResponse = {
  sources: M3uSourceRecord[];
};

export type UpsertM3uSourceRequest = {
  name: string;
  url: string;
  groups?: string[];
  refreshIntervalMinutes?: number | null;
};

export type M3uSourceResponse = {
  source: M3uSourceRecord;
};

export type RefreshM3uSourceResponse = {
  source: M3uSourceRecord;
  catalog: Catalog;
  addedChannels: number;
  addedSources: number;
  skipped: number;
};

export type EventInput = {
  id?: string;
  sport: Sport;
  competition: string;
  title: string;
  home?: string | null;
  away?: string | null;
  startsAt: string;
  timeKnown: boolean;
  durationEstMin?: number | null;
  broadcasters?: string[];
  source?: string;
  confidence?: "confirmed" | "tentative";
};

export type ListEventsQuery = {
  from?: string;
  to?: string;
  sport?: Sport;
};

export type ListEventsResponse = {
  events: AgendaEvent[];
};

export type CreateEventRequest = EventInput;

export type CreateEventResponse = {
  catalog: Catalog;
  event: AgendaEvent;
};

export type ImportEventsRequest = {
  source: string;
  events: EventInput[];
};

export type ImportEventsResponse = {
  catalog: Catalog;
  source: string;
  count: number;
};

export type DeleteEventResponse = {
  catalog: Catalog;
};

export type CatalogCheckStatus = "ok" | "unreachable" | "timeout" | "unsupported";

export type CatalogCheckMode = "metadata" | "real";

export type CatalogCheckRequest = {
  channelIds?: string[];
  mode?: CatalogCheckMode;
};

export type CatalogCheckSourceResult = {
  sourceId: string;
  channelId: string;
  kind: SourceKind;
  status: CatalogCheckStatus;
  latencyMs: number;
  httpStatus: number | null;
  reason: string | null;
};

export type CatalogCheckChannelResult = {
  channelId: string;
  name: string;
  status: CatalogCheckStatus;
  sources: CatalogCheckSourceResult[];
  finalSourceIds?: string[];
};

export type CatalogCheckSummary = {
  totalChannels: number;
  checkedChannels: number;
  skippedChannels: number;
  totalSources: number;
  checkedSources: number;
  skippedSources: number;
  ok: number;
  unreachable: number;
  timeout: number;
  unsupported: number;
};

export type CatalogCheckResponse = {
  mode?: CatalogCheckMode;
  checkedAt: string;
  durationMs: number;
  channels: CatalogCheckChannelResult[];
  summary: CatalogCheckSummary;
  reordered?: boolean;
};

export type AccountRecord = {
  id: string;
  name: string;
  createdAt: string;
  revokedAt: string | null;
  activeDevices: number;
  pendingInvites: number;
};

export type ListAccountsResponse = {
  accounts: AccountRecord[];
};

export type CreateAccountRequest = {
  name: string;
};

export type CreateAccountResponse = {
  account: AccountRecord;
};

export type RevokeAccountResponse = {
  ok: true;
  revokedDevices: number;
};

export type PurgeDeviceResponse = {
  ok: true;
  purged: true;
};

export type PurgeAccountResponse = {
  ok: true;
  purged: true;
  purgedDevices: number;
  purgedInvites: number;
};

export type InviteRecord = {
  id: string;
  accountId: string;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  usedDeviceId: string | null;
  revokedAt: string | null;
};

export type ListInvitesResponse = {
  invites: InviteRecord[];
};

export type CreateInviteRequest = {
  ttlHours?: number;
};

export type CreateInviteResponse = {
  invite: InviteRecord;
  token: string;
  inviteFragment: string;
};

export type RedeemInviteRequest = {
  token: string;
  name?: string;
};

export type RedeemInviteResponse = {
  accountId: string;
  accountName: string;
  deviceId: string;
  role: "lector";
};

export type DeviceFlowStartRequest = {
  deviceName?: string;
};

export type DeviceFlowStartResponse = {
  userCode: string;
  pollSecret: string;
  expiresAt: string;
  expiresInSec: number;
  intervalSec: number;
};

export type DeviceFlowApproveRequest = {
  code: string;
  deviceName?: string;
  accountId?: string;
};

export type DeviceFlowApproveResponse = {
  ok: true;
  deviceId: string;
  deviceName: string;
  role: "lector";
  accountId: string;
};

export type DeviceFlowPollRequest = {
  pollSecret: string;
};

export type DeviceFlowPollResponse =
  | {
    status: "pending";
    expiresAt: string;
    intervalSec: number;
  }
  | {
    status: "approved";
    token: string;
    deviceId: string;
    deviceName: string;
    role: "lector";
    accountId: string;
  };


