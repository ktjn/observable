import { fetchTraceHistogram, getTrace, searchTraces } from "../api/traces";
import { fetchLogHistogram, getLogContext, searchLogs, tailLogs } from "../api/logs";
import { listTenants, createTenant, listEnvironments } from "../api/tenants";
import { submitNlqQuery } from "../api/nlq";
import {
  createDashboard,
  listDashboards,
  getDashboard,
  updateDashboard,
  deleteDashboard,
  exportDashboard,
  importDashboard,
} from "../api/dashboards";
import {
  listServiceSummaries,
  listServices,
  getTopology,
  getServiceSummary,
  getServiceResponseTimeHistory,
} from "../api/services";
import { listMetrics, getMetricGroupPoints } from "../api/metrics";
import { listChangeEvents } from "../api/changeEvents";
import {
  listAlertRules,
  createAlertRule,
  silenceAlertRule,
  getAlertRule,
  setAlertRuleRunbook,
} from "../api/alerts";
import {
  listIncidents,
  getIncident,
  acknowledgeIncident,
  updateIncidentStatus,
  resolveIncident,
  addIncidentComment,
  linkIncidentDeployment,
  escalateIncident,
} from "../api/incidents";
import { listDeployments } from "../api/deployments";
import { listSlos, createSlo } from "../api/slos";
import {
  listNotificationChannels,
  createNotificationChannel,
  deleteNotificationChannel,
} from "../api/notifications";
import {
  addSavedViewGrant,
  createSavedView,
  deleteSavedView,
  fetchSavedViewGrants,
  fetchSavedViews,
  revokeSavedViewGrant,
  updateSavedView,
} from "../api/savedViews";
import { getInfrastructureDetail, listInfrastructure } from "../api/infrastructure";
import { fetchAvailableModels, getConfig, getFirstSignalStatus, saveLlmConfig } from "../api/setup";
import { createToken, deleteToken, listTokens, renewToken, restoreToken, revokeToken } from "../api/tokens";
import {
  addMember,
  listMembers,
  removeMember,
  revokeMemberSessions,
  updateMemberRole,
} from "../api/admin-members";
import { getTenantUsageReport } from "../api/usage";
import { initiateLogin, logout, me } from "../api/auth";
import type { RuntimeApi } from "./types";
import { httpCatalog } from "../api/catalog";
import { httpViewSubscriptions } from "../api/viewSubscriptions";

/** Delegates to the existing production `fetch` calls with zero behavior change. */
export const httpRuntime: RuntimeApi = {
  mode: "http",
  catalog: httpCatalog,
  viewSubscriptions: httpViewSubscriptions,
  tenants: {
    list: listTenants,
    create: createTenant,
    listEnvironments,
  },
  traces: {
    search: searchTraces,
    get: getTrace,
    histogram: fetchTraceHistogram,
  },
  logs: {
    histogram: fetchLogHistogram,
    search: searchLogs,
    context: getLogContext,
    tail: tailLogs,
  },
  services: {
    list: listServiceSummaries,
    listNames: listServices,
    summary: getServiceSummary,
    responseTimeHistory: getServiceResponseTimeHistory,
  },
  topology: {
    get: getTopology,
  },
  metrics: {
    list: listMetrics,
    points: getMetricGroupPoints,
  },
  changeEvents: {
    list: listChangeEvents,
  },
  alerts: {
    list: listAlertRules,
    get: getAlertRule,
    create: createAlertRule,
    silence: silenceAlertRule,
    setRunbook: setAlertRuleRunbook,
  },
  incidents: {
    list: listIncidents,
    get: getIncident,
    acknowledge: acknowledgeIncident,
    updateStatus: updateIncidentStatus,
    resolve: resolveIncident,
    addComment: addIncidentComment,
    linkDeployment: linkIncidentDeployment,
    escalate: escalateIncident,
  },
  slos: {
    list: listSlos,
    create: createSlo,
  },
  notificationChannels: {
    list: listNotificationChannels,
    create: createNotificationChannel,
    delete: deleteNotificationChannel,
  },
  savedViews: {
    list: fetchSavedViews,
    create: createSavedView,
    update: updateSavedView,
    delete: deleteSavedView,
    listGrants: fetchSavedViewGrants,
    addGrant: addSavedViewGrant,
    revokeGrant: revokeSavedViewGrant,
  },
  infrastructure: {
    list: (tenantId, params) =>
      listInfrastructure(tenantId, {
        ...(params.service ? { service: params.service } : {}),
        ...(params.environment ? { environment: params.environment } : {}),
        ...(params.entity_type ? { entity_type: params.entity_type } : {}),
        ...(params.parent_id ? { parent_id: params.parent_id } : {}),
      }),
    get: getInfrastructureDetail,
  },
  setup: {
    getFirstSignalStatus,
    getConfig,
    saveLlmConfig,
    fetchAvailableModels,
  },
  tokens: {
    list: listTokens,
    create: createToken,
    revoke: revokeToken,
    renew: renewToken,
    restore: restoreToken,
    delete: deleteToken,
  },
  members: {
    list: listMembers,
    add: addMember,
    updateRole: updateMemberRole,
    remove: removeMember,
    revokeSessions: revokeMemberSessions,
  },
  usage: {
    report: getTenantUsageReport,
  },
  auth: {
    me,
    login: initiateLogin,
    logout,
  },
  deployments: {
    list: listDeployments,
  },
  nlq: {
    execute: submitNlqQuery,
  },
  dashboards: {
    list: listDashboards,
    get: getDashboard,
    create: createDashboard,
    update: updateDashboard,
    delete: deleteDashboard,
    export: exportDashboard,
    import: importDashboard,
  },
};
