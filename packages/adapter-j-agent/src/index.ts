// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-j-agent — J-Tech Tools-as-a-Core (J-Agent Wire Adapter)
 *
 * Standalone Scale 2 Resident J-Agent UDS Wire Adapter:
 * - Mode 0660 Unix Domain Socket Server / Client with NDJSON (\n) framing
 * - RFC 8785 JSON Canonicalization Scheme (JCS) + 32-byte constant-time HMAC-SHA256
 * - Tri-Plane & 4-Tier Sovereign RBAC Enforcement Gate
 * - 4-Capability Zero-Bloat Seam Helpers (Zone A, Zone B, Untrusted Envelopes, Blob Handles)
 * - GoldenTest fixture export & verified trajectory eligibility
 * - 0-Residue Clean Eject Helper with strict workstation SHM safety
 */

export {
  SESSION_TTL_MAX_MS,
  CLOCK_SKEW_TOLERANCE_MS,
  NonceReplayCache,
  isJAgentSessionEnvelope,
  createSignedSessionEnvelopeSync,
  createSignedSessionEnvelope,
  createJAgentSessionEnvelopeSync,
  createJAgentSessionEnvelope,
  verifySignedSessionEnvelope,
  verifySessionEnvelope,
} from './session.ts';
export {
  normalizeResidentMessage,
  dispatchResidentMessage,
} from './dispatch.ts';
export {
  MIN_MESSAGE_BYTES,
  DEFAULT_MAX_MESSAGE_BYTES,
  DEFAULT_MAX_CONNECTIONS,
  DEFAULT_SOCKET_IDLE_TIMEOUT_MS,
  DEFAULT_STOP_DRAIN_TIMEOUT_MS,
  DEFAULT_CLIENT_TIMEOUT_MS,
  DEFAULT_SOCKET_PATH,
  DEFAULT_J_AGENT_RESIDENT_SOCKET_PATH,
  DEFAULT_TAAC_APP_SOCKET_PATH,
  isWindowsNamedPipePath,
  validateSocketPathForPlatform,
  resolveTaacAppSocketPath,
  resolveJAgentResidentSocketPath,
  ResidentServer,
  createResidentServer,
} from './server.ts';
export {
  normalizeResidentResponse,
  ResidentClient,
  createResidentClient,
} from './client.ts';
export {
  isValidBlobHandle,
  formatBlobHandle,
  getZoneACatalog,
  resolveDeferredTool,
  wrapUntrustedResult,
  exportGoldenTestFixtures,
  isTrajectoryEligible,
  bindDomainPortToUds,
} from './seam.ts';
export {
  createBilingualBm25Router,
  createMrlProbeToolRouter,
  getFilteredZoneACatalog,
} from './router.ts';
export { DEFAULT_PRESERVE_PATTERNS, ejectResidentBridge } from './eject.ts';

export type {
  DryRunDiff,
  SessionEnvelopePayload,
  SignedSessionEnvelope,
  JAgentSessionEnvelopePayload,
  JAgentSessionEnvelopeInput,
  JAgentSignedSessionEnvelope,
  CompatibleSessionEnvelope,
  VerifiedSessionPayload,
  ResidentIpcMessageType,
  ResidentIpcAction,
  ResidentIpcMessage,
  JAgentIpcDispatchPayload,
  JAgentResidentIpcMessage,
  CompatibleResidentIpcMessage,
  NormalizedResidentMessage,
  ResidentIpcResponseError,
  ResidentIpcResponse,
  ToolRouterOptions,
  ToolRouterPort,
  ResidentServerOptions,
  ResidentClientOptions,
  GoldenTestFixtureDescriptor,
  EjectOptions,
  EjectResult,
  TrajectoryEligibilityResult,
} from './types.ts';
export type { VerifySessionOptions } from './session.ts';
export type { DispatchContext, UdsDispatchOptions } from './dispatch.ts';
export type { ResidentSendOptions, ResidentDispatchCallOptions } from './client.ts';
export type { ExportGoldenFixturesOptions } from './seam.ts';
export type { MrlProbeRouterConfig } from './router.ts';
