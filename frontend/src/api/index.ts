import axios from 'axios';

const api = axios.create({
  baseURL: '/api'
});

export const getBangumiCollections = (type?: number, offset = 0, limit = 30) => {
  const params = new URLSearchParams();
  if (type) params.set('type', String(type));
  params.set('offset', String(offset));
  params.set('limit', String(limit));
  return api.get(`/bangumi/collections?${params.toString()}`);
};

export const searchMikan = (q: string) => {
  return api.get(`/mikan/search?q=${encodeURIComponent(q)}`);
};

export const getMikanBangumi = (id: number) => {
  return api.get(`/mikan/bangumi-detail/${id}?ts=${Date.now()}`);
};

export const getConfig = () => {
  return api.get('/config');
};

export const updateConfig = (payload: any) => {
  return api.patch('/config', payload);
};

export const getSubscriptions = () => {
  return api.get('/rss');
};

export const getRules = () => {
  return api.get('/rules');
};

export const getJimakuEntry = (entryId: number) => {
  return api.get(`/jimaku/entry/${entryId}`);
};

export const getSubtitleDecisions = (params?: {
  state?: "pass" | "fail" | "uncertain";
  offset?: number;
  limit?: number;
}) => {
  const query = new URLSearchParams();
  if (params?.state) query.set("state", params.state);
  if (typeof params?.offset === "number") query.set("offset", String(params.offset));
  if (typeof params?.limit === "number") query.set("limit", String(params.limit));
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return api.get(`/subtitle-validation/decisions${suffix}`);
};

export const getSubtitleAudit = (params?: {
  decisionRecordId?: number;
  status?: "pending-review" | "action-running" | "action-complete" | "aborted" | "failed";
}) => {
  const query = new URLSearchParams();
  if (typeof params?.decisionRecordId === "number") {
    query.set("decisionRecordId", String(params.decisionRecordId));
  }
  if (params?.status) {
    query.set("status", params.status);
  }
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return api.get(`/subtitle-validation/audit${suffix}`);
};

export const postSubtitleIntervention = (attemptId: number, action: "approve" | "reject") => {
  return api.post(`/subtitle-validation/attempts/${attemptId}/intervention`, { action });
};

export const getSubtitleRollout = () => {
  return api.get("/subtitle-validation/rollout");
};

export const patchSubtitleRollout = (payload: {
  rolloutStage?: "observe-only" | "manual-confirm" | "full-auto";
  rolloutPercentage?: number;
  rolloutSubscriptionIds?: number[];
  autoRollbackEnabled?: boolean;
  falsePositiveRollbackThreshold?: number;
  monitoringWindowHours?: number;
  remediationMode?: "dry-run" | "manual-confirm" | "full-auto";
}) => {
  return api.patch("/subtitle-validation/rollout", payload);
};