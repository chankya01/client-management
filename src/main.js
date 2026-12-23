import {
  addRequestClientContact,
  askAiAssistant,
  completePasswordRecoverySession,
  createClient,
  createClientContact,
  createMessage,
  createRequest,
  createSignedDownload,
  createSignatureDocument,
  createTeamMember,
  deleteClient,
  deleteRequest,
  deleteTeamMember,
  getSession,
  isLocalAutoLoginMode,
  loadClientContacts,
  loadClients,
  loadClosedRequests,
  loadDeliverables,
  loadMessages,
  loadMessageSummary,
  requestProtonInboundSync,
  loadProfile,
  loadRequestAssignments,
  loadRequestClientContacts,
  loadRequests,
  loadSignatureByToken,
  loadSignatureDocuments,
  uploadSignatureDocumentFile,
  loadTeam,
  onAuthStateChange,
  removeClientContact,
  removeRequestClientContact,
  sendPasswordReset,
  setRequestClientContacts,
  setRequestAssignments,
  signSignatureRecipient,
  signInWithPassword,
  signOut,
  updateClient,
  updateOwnProfile,
  updatePassword,
  updateRequest,
  updateTeamMember,
  uploadRequestAttachment
} from "./api.js";
import { supabase } from "./supabase.js";
import { richTextHtmlFromPlainText, sanitizeRichTextHtml, stripQuotedReplyHtml } from "./messageFormatting.js";

const root = document.getElementById("root");
const APP_NAME = "Clients";
// Client access is intentionally paused while email is the supported client
// communication channel. Re-enable this flag when the client portal is needed.
const CLIENT_PORTAL_ENABLED = false;

function signatureTokenFromUrl() {
  if (typeof window === "undefined") return "";
  const queryToken = new URLSearchParams(window.location.search).get("sign");
  if (queryToken) return queryToken;
  const match = window.location.pathname.match(/^\/sign\/([^/]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

const state = {
  session: null,
  profile: null,
  clientPortalDisabled: false,
  requests: [],
  activeRequest: null,
  messages: [],
  messagesByRequest: {},
  messageAttachmentsLoaded: {},
  unreadCounts: {},
  deliverables: [],
  history: [],
  clients: [],
  clientContacts: [],
  team: [],
  requestAssignments: [],
  requestClientContacts: [],
  signatureDocuments: [],
  publicSignature: null,
  publicSignatureDraft: {},
  publicSignatureToken: signatureTokenFromUrl(),
  publicSignatureError: "",
  publicProposalPage: "services",
  messageDrafts: {},
  messageHtmlDrafts: {},
  messagePreviewOpen: {},
  messageSoundEnabled: typeof window !== "undefined"
    && window.localStorage.getItem("requestManagementMessageSound") === "true",
  clientDraft: {},
  requestDraft: {},
  teamDraft: {},
  profileDraft: {},
  skipClientDraftCapture: false,
  skipRequestDraftCapture: false,
  skipTeamDraftCapture: false,
  skipProfileDraftCapture: false,
  skipMessageDraftCapture: false,
  ccContactDrafts: {},
  signatureDraft: {},
  pendingActions: new Set(),
  selectedRequestId: null,
  selectedClientId: null,
  requestClientSelection: null,
  signatureClientSelection: null,
  signatureDocumentKind: "proposal",
  selectedSignatureDocumentId: null,
  proposalViewer: null,
  aiAssistantOpen: false,
  aiAssistantExpanded: false,
  aiAssistantDraft: "",
  aiAssistantMessages: [],
  aiAssistantLeadDraft: null,
  aiAssistantLeadDraftMissing: [],
  aiAssistantLoading: false,
  aiAssistantSessionId: 0,
  editingClientId: null,
  editingRequestId: null,
  editingTeamId: null,
  clientFormOpen: false,
  requestFormOpen: false,
  proposalFormOpen: false,
  teamFormOpen: false,
  showPasswordForm: false,
  authView: isPasswordRecoveryFlow() ? "reset-password" : "signin",
  page: "dashboard",
  loading: true,
  loadError: "",
  toast: ""
};

const adminPages = ["admin-dashboard", "admin-clients", "admin-client-detail", "admin-requests", "admin-request-detail", "admin-messages", "admin-documents", "admin-mnda", "admin-team", "admin-settings"];
const clientPages = ["dashboard", "messages", "request", "account"];
const managementRoles = ["owner", "project_manager"];
const workRoles = ["developer", "reviewer", "assignee"];
const internalRoles = [...managementRoles, ...workRoles];
const workPortalPages = ["admin-dashboard", "admin-requests", "admin-request-detail", "admin-messages", "admin-documents", "admin-mnda", "admin-team", "admin-settings"];
const LOAD_TIMEOUT_MS = 20000;
// Realtime delivers new rows immediately. This interval is only a safety net
// for reconnects or environments where Supabase Realtime is unavailable.
const MESSAGE_POLL_MS = 60000;
const UNREAD_POLL_MS = 30000;
const UNREAD_BATCH_SIZE = 4;
const LAST_PAGE_KEY = "requestManagementLastPage";
const LAST_REQUEST_KEY = "requestManagementLastRequest";
const serviceCatalog = [
  "WCAG Accessibility Audit",
  "VPAT / ACR",
  "Technical Support",
  "Certification",
  "User Testing",
  "Document Remediation",
  "Custom Accessibility Statement",
  "Expedited Accessibility"
];
let loadGeneration = 0;
let messagePollInFlight = false;
let unreadPollInFlight = false;
let messageRealtimeChannel = null;
let messageRealtimeRequestId = "";
let messageAudioContext = null;

function withTimeout(promise, label, ms = LOAD_TIMEOUT_MS) {
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      window.setTimeout(() => reject(new Error(`${label} took too long. Please sign out and sign in again, or check Supabase profile/RLS setup.`)), ms);
    })
  ]);
}

async function safeLoad(label, loader, fallback) {
  try {
    return await loader();
  } catch (error) {
    console.warn(`[${APP_NAME}] ${label} failed`, error);
    return fallback;
  }
}

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function statusLabel(status) {
  const normalizedStatus = workflowStatusKey(status);
  const labels = {
    new: "New Lead",
    scoping: "Scoping",
    agreement: "Proposal Sent",
    proposal_sent: "Proposal Sent",
    signed: "Signed",
    payment: "Payment",
    in_progress: "In Progress",
    validation: "Validation",
    closed: "Completed",
    cancelled: "Cancelled"
  };
  return labels[normalizedStatus] || String(status || "new")
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function statusDescription(status) {
  const normalizedStatus = workflowStatusKey(status);
  const descriptions = {
    new: "Client provided project details.",
    scoping: "Scope and quote are being prepared.",
    agreement: "Agreement details are being handled with the client.",
    proposal_sent: "The proposal is with the client for review and approval.",
    signed: "The agreement has been signed and client work is unlocked.",
    payment: "Payment is pending, received, or being confirmed.",
    in_progress: "Audit, tracker setup, remediation, or assigned work is in progress.",
    validation: "Fixes are being validated.",
    closed: "Process complete.",
    cancelled: "Request cancelled."
  };
  return descriptions[normalizedStatus] || "Pending";
}

function workflowStatusKey(status) {
  if (["quote_sent"].includes(status)) return "scoping";
  if (["agreement_pending", "agreement_acknowledged"].includes(status)) return "agreement";
  if (["remediation", "client_fixes", "delivered", "tracker_uploaded"].includes(status)) return "in_progress";
  if (["documentation_issued"].includes(status)) return "closed";
  return status || "new";
}

function signatureDocumentForRequest(requestId) {
  return state.signatureDocuments
    .filter((document) => document.request_id === requestId)
    .sort((left, right) => new Date(right.updated_at || right.created_at || 0).getTime() - new Date(left.updated_at || left.created_at || 0).getTime())[0] || null;
}

function requestHasSignedAgreement(requestOrId) {
  const requestId = typeof requestOrId === "string" ? requestOrId : requestOrId?.id;
  if (!requestId) return false;
  const document = signatureDocumentForRequest(requestId);
  return Boolean(document && (
    document.status === "completed"
    || (document.events || []).some((event) => event.event_type === "completed")
    || (document.recipients || []).some((recipient) => recipient.role === "signer" && recipient.status === "signed")
  ));
}

function lifecycleStageKey(request) {
  if (requestHasSignedAgreement(request)) return "signed";
  return workflowStatusKey(request?.status);
}

function isLeadRequest(request) {
  return !requestHasSignedAgreement(request) && !["in_progress", "validation", "closed"].includes(workflowStatusKey(request?.status));
}

function isActiveClientRequest(request) {
  return requestHasSignedAgreement(request) || ["in_progress", "validation"].includes(workflowStatusKey(request?.status));
}

function isClientLifecycleRequest(request) {
  return requestHasSignedAgreement(request)
    || ["signed", "payment", "in_progress", "validation", "closed"].includes(workflowStatusKey(request?.status));
}

function isClientRecord(client) {
  if (!client?.id) return false;
  const clientRequests = state.requests.filter((request) => request.client_id === client.id);
  if (clientRequests.length) return clientRequests.some(isClientLifecycleRequest);
  return clientStatusKey(client.status) === "signed";
}

function lifecycleStageLabel(request) {
  if (requestHasSignedAgreement(request)) return "Signed";
  return statusLabel(request?.status);
}

function trackerStageKey(request) {
  if (requestHasSignedAgreement(request)) return "signed";
  if (["agreement", "payment"].includes(workflowStatusKey(request?.status))) return "proposal_sent";
  return workflowStatusKey(request?.status);
}

function clientStatusKey(status) {
  return ["signed", "active", "ongoing"].includes(String(status || "").toLowerCase()) ? "signed" : "unsigned";
}

function isTerminalRequestStatus(status) {
  return ["closed", "cancelled"].includes(workflowStatusKey(status));
}

function roleLabel(role) {
  if (role === "owner") return "Admin";
  if (role === "project_manager") return "Project Manager";
  return statusLabel(role || "Team Member");
}

function isPasswordRecoveryFlow(event) {
  if (event === "PASSWORD_RECOVERY") return true;
  if (typeof window === "undefined") return false;
  const params = new URLSearchParams(window.location.search);
  const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  return params.get("mode") === "password-reset"
    || params.get("type") === "recovery"
    || (params.has("code") && params.get("mode") === "password-reset")
    || hashParams.get("type") === "recovery";
}

function passwordRecoveryPage() {
  if (!isInternal()) return "account";
  return "admin-settings";
}

function clearPasswordRecoveryUrl() {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  if (params.get("mode") !== "password-reset" && params.get("type") !== "recovery" && !params.has("code") && !window.location.hash.includes("type=recovery")) return;
  window.history.replaceState({}, document.title, window.location.pathname);
}

function requestServices(request) {
  return String(request?.service_type || "")
    .split(/\s*,\s*|\s*\+\s*|\s*;\s*/)
    .map((service) => service.trim())
    .filter(Boolean);
}

function servicesText(request) {
  const services = requestServices(request);
  return services.length ? services.join(", ") : "Accessibility service";
}

function serviceCheckboxes(selectedText) {
  const selectedServices = new Set(requestServices({ service_type: selectedText }));
  return `
    <div class="field wide service-dropdown" data-service-dropdown>
      <span>Services</span>
      <button class="service-dropdown-toggle" type="button" data-action="toggle-services" aria-expanded="false">
        <span data-service-summary>${selectedServices.size ? escapeHtml(Array.from(selectedServices).join(", ")) : "Select Services"}</span>
        <span aria-hidden="true">▾</span>
      </button>
      <div class="service-dropdown-menu" data-service-menu hidden>
        ${serviceCatalog.map((service) => `
          <label>
            <input type="checkbox" name="services" value="${escapeHtml(service)}" ${selectedServices.has(service) ? "checked" : ""} />
            <span>${escapeHtml(service)}</span>
          </label>
        `).join("")}
        <div class="form-actions">
          <button class="secondary small-action" type="button" data-action="close-services">Done</button>
        </div>
      </div>
      <small class="helper">Select one or more services.</small>
    </div>
  `;
}

function statusTracker(request) {
  const steps = [
    "new",
    "scoping",
    "proposal_sent",
    "signed",
    "in_progress",
    "validation",
    "closed"
  ];
  const currentIndex = Math.max(0, steps.indexOf(trackerStageKey(request)));
  return `
    <section class="card">
      <p class="section-label">Status Tracker</p>
      <div class="status-timeline">
        ${steps.map((step, index) => `
          <div class="timeline-step ${index < currentIndex ? "done" : ""} ${index === currentIndex ? "current" : ""}">
            <span class="timeline-dot"></span>
            <div>
              <strong>${statusLabel(step)}</strong>
              <small>${index < currentIndex ? "Completed" : index === currentIndex ? statusDescription(step) : "Pending"}</small>
            </div>
          </div>
        `).join("")}
      </div>
    </section>
  `;
}

function formatDate(value) {
  if (!value) return "-";
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    year: "numeric"
  }).format(new Date(value));
}

function formatTime(value) {
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(value));
}

function formatFileSize(bytes) {
  const size = Number(bytes || 0);
  if (!size) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function showToast(message) {
  state.toast = message;
  render();
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => {
    state.toast = "";
    render();
  }, 3200);
}

function friendlyErrorMessage(error) {
  const message = String(error?.message || error || "Something went wrong.");
  const lower = message.toLowerCase();
  if (lower.includes("duplicate key") || lower.includes("already exists") || lower.includes("23505")) {
    if (lower.includes("request")) {
      return "A request with the same generated number already exists. Please try creating it again.";
    }
    if (lower.includes("email")) {
      return message.includes("already exists")
        ? message
        : "A record with this email already exists. Please use the existing record.";
    }
    return message.includes("already exists")
      ? message
      : "A duplicate record already exists. Please use the existing record or try again.";
  }
  if (lower.includes("row level security") || lower.includes("violates row-level security")) {
    return "Permission issue: your account is not allowed to perform this action yet. Please ask an admin to check access policies.";
  }
  if (lower.includes("invalid login credentials")) return "Invalid email or password.";
  if (lower.includes("failed to fetch") || lower.includes("load failed") || lower.includes("network")) {
    return "Network error. Please check your connection and try again.";
  }
  return message;
}

function showAppError(error, context = "Action failed") {
  console.error(`[${APP_NAME}] ${context}`, error);
  showToast(friendlyErrorMessage(error));
}

function setActionElementBusy(element, busy) {
  if (!element) return;
  const buttons = element.matches?.("button")
    ? [element]
    : Array.from(element.querySelectorAll("button[type='submit'], button.primary, button.secondary, button.danger-link"));
  buttons.forEach((button) => {
    if (busy) {
      button.dataset.originalText = button.dataset.originalText || button.textContent;
      button.disabled = true;
      if (button.type === "submit" || button.classList.contains("primary")) button.textContent = "Working...";
    } else {
      button.disabled = false;
      if (button.dataset.originalText) {
        button.textContent = button.dataset.originalText;
        delete button.dataset.originalText;
      }
    }
  });
}

async function withActionLock(key, element, action) {
  if (state.pendingActions.has(key)) return null;
  state.pendingActions.add(key);
  setActionElementBusy(element, true);
  try {
    return await action();
  } finally {
    state.pendingActions.delete(key);
    setActionElementBusy(element, false);
  }
}

function defaultPage() {
  if (state.profile?.must_change_password) {
    if (!isInternal()) return "account";
    return "admin-settings";
  }
  if (canAccessManagementPages()) return "admin-dashboard";
  return isInternal() ? "admin-dashboard" : "dashboard";
}

function pageIsAllowed(page) {
  if (!isInternal()) return clientPages.includes(page);
  return allowedInternalPages().includes(page);
}

function allowedInternalPages() {
  return canAccessManagementPages() ? adminPages : workPortalPages;
}

function savedPage() {
  if (state.profile?.must_change_password) return null;
  const page = localStorage.getItem(LAST_PAGE_KEY);
  return page && pageIsAllowed(page) ? page : null;
}

function routePage() {
  if (typeof window === "undefined" || state.profile?.must_change_password) return null;
  const page = new URLSearchParams(window.location.search).get("page");
  return page && pageIsAllowed(page) ? page : null;
}

function routeRequestId() {
  if (typeof window === "undefined") return "";
  return new URLSearchParams(window.location.search).get("request") || "";
}

async function restorePageAfterPortalLoad({ fallbackToCurrent = false } = {}) {
  const page = routePage()
    || (fallbackToCurrent && pageIsAllowed(state.page) ? state.page : null)
    || savedPage()
    || defaultPage();
  const requestId = routeRequestId() || state.activeRequest?.id;

  if (requestId && pageUsesRequestParam(page)) {
    await setActiveRequest(requestId, { page, markRead: false });
  } else {
    state.page = page;
    rememberPage();
  }
}

function rememberPage() {
  if (pageIsAllowed(state.page)) {
    localStorage.setItem(LAST_PAGE_KEY, state.page);
  }
}

function currentRoute() {
  const params = new URLSearchParams();
  if (state.page) params.set("page", state.page);
  if (pageUsesRequestParam(state.page) && state.activeRequest?.id) params.set("request", state.activeRequest.id);
  if (state.selectedClientId) params.set("client", state.selectedClientId);
  return `${window.location.pathname}?${params.toString()}`;
}

function syncBrowserHistory({ replace = false } = {}) {
  if (typeof window === "undefined" || !pageIsAllowed(state.page)) return;
  const route = currentRoute();
  if (window.location.pathname + window.location.search === route) return;
  const method = replace ? "replaceState" : "pushState";
  window.history[method]({ page: state.page, requestId: state.activeRequest?.id || null }, "", route);
}

function closeServiceDropdownsOnOutsideClick(event) {
  if (event.target.closest?.("[data-service-dropdown], [data-assignment-dropdown], [data-cc-dropdown]")) return;
  document.querySelectorAll("[data-service-menu]").forEach((menu) => {
    menu.hidden = true;
    const toggle = menu.closest("[data-service-dropdown]")?.querySelector("[data-action='toggle-services']");
    toggle?.setAttribute("aria-expanded", "false");
  });
  document.querySelectorAll("[data-assignment-menu]").forEach((menu) => {
    menu.hidden = true;
    const toggle = menu.closest("[data-assignment-dropdown]")?.querySelector("[data-action='toggle-assignments']");
    toggle?.setAttribute("aria-expanded", "false");
  });
  document.querySelectorAll("[data-cc-menu]").forEach((menu) => {
    menu.hidden = true;
    const toggle = menu.closest("[data-cc-dropdown]")?.querySelector("[data-action='toggle-cc-contacts']");
    toggle?.setAttribute("aria-expanded", "false");
  });
}

function nextServiceVersionLabel(requestId) {
  const messages = state.messagesByRequest[requestId] || [];
  const versions = messages
    .map((message) => String(message.message || "").match(/Services v(\d+)/i)?.[1])
    .filter(Boolean)
    .map(Number);
  const nextVersion = versions.length ? Math.max(...versions) + 1 : 1;
  return `Services v${nextVersion}`;
}

function serviceVersionMessage({ versionLabel, services }) {
  return `${versionLabel}: ${services || "No services selected"}.`;
}

function statusChangeMessage({ previousStatus, nextStatus, actorName }) {
  return `Status updated by ${actorName || "Team Member"}: ${statusLabel(previousStatus)} → ${statusLabel(nextStatus)}.`;
}

function displayText(value, fallback = "Not Set") {
  const text = String(value || "").trim();
  return text || fallback;
}

function canonicalText(value) {
  return String(value || "").trim().replace(/\s+/g, " ");
}

function canonicalServices(value) {
  return requestServices({ service_type: value })
    .map((service) => service.toLowerCase())
    .sort()
    .join("|");
}

function teamNamesForIds(profileIds = []) {
  const profileIdSet = new Set(profileIds.filter(Boolean));
  const names = state.team
    .filter((member) => profileIdSet.has(member.id))
    .map((member) => member.full_name);
  const missingIds = [...profileIdSet].filter((id) => !state.team.some((member) => member.id === id));
  return [...names, ...missingIds].sort((left, right) => left.localeCompare(right));
}

function contactsForDisplay(contacts = []) {
  return contacts
    .map((contact) => ({
      name: String(contact.name || "").trim(),
      email: String(contact.email || "").trim().toLowerCase()
    }))
    .filter((contact) => contact.email)
    .sort((left, right) => left.email.localeCompare(right.email));
}

function listDisplay(items = [], fallback = "None") {
  return items.length ? items.join(", ") : fallback;
}

function contactDisplay(contacts = []) {
  return listDisplay(contactsForDisplay(contacts).map((contact) => (
    contact.name ? `${contact.name} <${contact.email}>` : contact.email
  )));
}

function contactComparison(contacts = []) {
  return contactsForDisplay(contacts)
    .map((contact) => `${contact.name.toLowerCase()}<${contact.email}>`)
    .join("|");
}

function newContactEmails(previousContacts = [], nextContacts = []) {
  const previousEmails = new Set(contactsForDisplay(previousContacts).map((contact) => contact.email));
  return contactsForDisplay(nextContacts)
    .map((contact) => contact.email)
    .filter((email) => email && !previousEmails.has(email));
}

function requestUpdateMessage({
  previousRequest,
  nextRequest,
  previousAssignedIds,
  nextAssignedIds,
  previousContacts,
  nextContacts,
  actorName
}) {
  const changes = [];
  const addChange = (label, before, after, beforeCompare = before, afterCompare = after) => {
    if (beforeCompare === afterCompare) return;
    changes.push(`- ${label}: ${before} → ${after}`);
  };

  addChange("Client", clientName(previousRequest.client_id), clientName(nextRequest.clientId), previousRequest.client_id, nextRequest.clientId);
  addChange("Title", displayText(previousRequest.title), displayText(nextRequest.title), canonicalText(previousRequest.title), canonicalText(nextRequest.title));
  addChange("Description", displayText(previousRequest.description), displayText(nextRequest.description), canonicalText(previousRequest.description), canonicalText(nextRequest.description));
  addChange("Services", displayText(previousRequest.service_type), displayText(nextRequest.serviceType), canonicalServices(previousRequest.service_type), canonicalServices(nextRequest.serviceType));
  addChange("Due Date", formatDate(previousRequest.due_date), formatDate(nextRequest.dueDate), previousRequest.due_date || "", nextRequest.dueDate || "");
  addChange("Status", statusLabel(previousRequest.status), statusLabel(nextRequest.status), workflowStatusKey(previousRequest.status), workflowStatusKey(nextRequest.status));

  const previousTeamNames = teamNamesForIds(previousAssignedIds);
  const nextTeamNames = teamNamesForIds(nextAssignedIds);
  addChange(
    "Tagged Team Members",
    listDisplay(previousTeamNames),
    listDisplay(nextTeamNames),
    [...previousAssignedIds].sort().join("|"),
    [...nextAssignedIds].sort().join("|")
  );

  addChange(
    "CC Contacts",
    contactDisplay(previousContacts),
    contactDisplay(nextContacts),
    contactComparison(previousContacts),
    contactComparison(nextContacts)
  );

  if (!changes.length) return "";
  return [`Request updated by ${actorName || "Team Member"}:`, ...changes].join("\n");
}

function readStateKey() {
  return `requestManagementReadState:${state.profile?.id || "anonymous"}`;
}

function loadReadState() {
  try {
    return JSON.parse(localStorage.getItem(readStateKey()) || "{}");
  } catch {
    return {};
  }
}

function saveReadState(readState) {
  localStorage.setItem(readStateKey(), JSON.stringify(readState));
}

function messageNeedsRead(message) {
  const senderRole = message.profiles?.role;
  if (message.sender_id && message.sender_id === state.profile?.id) return false;
  if (!isInternal()) return senderRole !== "client";
  if (senderRole === "client") return true;
  if (senderRole) return false;
  return !state.team.some((member) => member.id === message.sender_id);
}

function calculateUnreadCounts() {
  const readState = loadReadState();
  state.unreadCounts = Object.fromEntries(state.requests.map((request) => {
    const messages = state.messagesByRequest[request.id] || [];
    const lastReadAt = readState[request.id] || "";
    const unreadCount = messages.filter((message) => (
      messageNeedsRead(message) && (!lastReadAt || new Date(message.created_at) > new Date(lastReadAt))
    )).length;
    return [request.id, unreadCount];
  }));
}

function totalUnreadCount() {
  return Object.values(state.unreadCounts).reduce((sum, count) => sum + Number(count || 0), 0);
}

function requestUnreadBadge(requestId) {
  const count = state.unreadCounts[requestId] || 0;
  return count ? `<span class="count">${count}</span>` : "";
}

function downloadFromUrl(url, fileName = "download") {
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noopener noreferrer";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function printAgreementDocument(details = {}, title = "Accessibility Services Agreement") {
  const printWindow = window.open("", "_blank");
  if (!printWindow) {
    showToast("Allow pop-ups to print or download this document.");
    return;
  }

  const documentMarkup = signatureDocumentKind(details) === "mnda"
    ? renderMndaTerms(details)
    : renderAgreementTerms(details);
  const stylesheetLinks = [...document.querySelectorAll('link[rel="stylesheet"]')]
    .map((link) => `<link rel="stylesheet" href="${escapeHtml(link.href)}" />`)
    .join("");

  printWindow.opener = null;
  printWindow.document.open();
  printWindow.document.write(`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${escapeHtml(title)}</title>
        ${stylesheetLinks}
        <style>
          @page { size: auto; margin: 0.55in; }
          html, body { background: #fff; margin: 0; }
          .agreement-print-site { display: block; min-height: 0; width: auto; background: #fff; }
          .agreement-print-document { box-sizing: border-box; max-width: 960px; margin: 0 auto; padding: 24px 0; }
          .agreement-print-document .proposal-terms-content { max-width: none; margin: 0; }
          .agreement-print-document .proposal-inline-editable { background: transparent; box-shadow: none; }
          @media print {
            .agreement-print-document { max-width: none; padding: 0; }
          }
        </style>
      </head>
      <body>
        <main class="agreement-print-site">
          <article class="proposal-document agreement-print-document">
            <section class="proposal-section proposal-terms-section">
              ${documentMarkup}
            </section>
          </article>
        </main>
      </body>
    </html>`);
  printWindow.document.close();

  let printed = false;
  const triggerPrint = () => {
    if (printed || printWindow.closed) return;
    printed = true;
    printWindow.focus();
    printWindow.print();
  };
  printWindow.addEventListener("load", () => window.setTimeout(triggerPrint, 250), { once: true });
  window.setTimeout(triggerPrint, 1200);
}

function messageDraftValue(requestId) {
  return escapeHtml(state.messageDrafts[requestId] || "");
}

function messageHtmlDraftValue(requestId) {
  const savedHtml = sanitizeRichTextHtml(state.messageHtmlDrafts[requestId] || "");
  return savedHtml || richTextHtmlFromPlainText(state.messageDrafts[requestId] || "");
}

function messagePreviewIsOpen(requestId) {
  return Boolean(requestId && state.messagePreviewOpen[requestId]);
}

function messagePreviewBodyMarkup(text, html = "") {
  const value = String(text || "").trim();
  const richHtml = sanitizeRichTextHtml(html);
  return value || richHtml
    ? (richHtml || formatMessageText(value))
    : `<span class="message-preview-empty">Your email preview will appear here.</span>`;
}

function messagePreviewMarkup(requestId) {
  const profile = state.profile || {};
  const sender = profile.full_name || profile.email || "You";
  const senderEmail = profile.email ? ` &lt;${escapeHtml(profile.email)}&gt;` : "";
  return `
    <div class="message-preview" data-message-preview="${escapeHtml(requestId)}">
      <div class="message-preview-toolbar">
        <span>Mail Preview</span>
        <span class="message-preview-meta">Helvetica · 14px</span>
      </div>
      <div class="message-preview-header">
        <strong>${escapeHtml(sender)}${senderEmail}</strong>
        <span>${escapeHtml(requestTitle() || "Request message")}</span>
      </div>
      <div class="message-preview-body">${messagePreviewBodyMarkup(state.messageDrafts[requestId], state.messageHtmlDrafts[requestId])}</div>
    </div>
  `;
}

function clearMessageDraft(requestId) {
  if (!requestId) return;
  delete state.messageDrafts[requestId];
  delete state.messageHtmlDrafts[requestId];
}

function clearMessageComposer(form, requestId) {
  clearMessageDraft(requestId);
  // A background message poll can render while the send request is in flight.
  // Prevent that render from capturing the just-sent text back into state.
  state.messageDrafts[requestId] = "";
  state.skipMessageDraftCapture = true;
  // HTMLFormElement.reset() restores the textarea's defaultValue. Because the
  // draft is rendered into that default value, reset() alone puts a sent
  // message straight back into the composer. Clear the live control after
  // resetting so the next render cannot capture the old text again.
  form?.reset();
  const textarea = form?.querySelector("textarea[data-message-draft]");
  if (textarea) textarea.value = "";
  const editor = form?.querySelector("[data-message-editor]");
  if (editor) editor.innerHTML = "";
}

function syncMessageEditor(editor) {
  if (!editor) return { message: "", html: "" };
  const requestId = editor.dataset.messageEditor;
  const message = String(editor.innerText || editor.textContent || "")
    .replace(/\u00a0/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const html = sanitizeRichTextHtml(editor.innerHTML);
  const textarea = document.getElementById(editor.dataset.messageTextInput);
  if (textarea) textarea.value = message;
  if (requestId) {
    state.messageDrafts[requestId] = message;
    state.messageHtmlDrafts[requestId] = html;
  }
  const preview = editor.closest("form")?.querySelector("[data-message-preview] .message-preview-body");
  if (preview) preview.innerHTML = messagePreviewBodyMarkup(message, html);
  return { message, html };
}

function messageEditorPayload(form) {
  const editor = form?.querySelector("[data-message-editor]");
  return syncMessageEditor(editor);
}

function addOptimisticMessage(requestId, message, isInternal = false, html = "") {
  if (!requestId || !message || !state.profile) return;
  const optimisticMessage = {
    id: `pending-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    request_id: requestId,
    sender_id: state.profile.id,
    message,
    message_html: sanitizeRichTextHtml(html),
    is_internal: isInternal,
    created_at: new Date().toISOString(),
    profiles: {
      full_name: state.profile.full_name || state.profile.email || "You",
      role: state.profile.role
    }
  };
  const existing = state.messagesByRequest[requestId] || state.messages || [];
  const nextMessages = [...existing, optimisticMessage];
  state.messagesByRequest[requestId] = nextMessages;
  if (state.activeRequest?.id === requestId) state.messages = nextMessages;
}

function clientDraftValue(field, fallback = "") {
  return state.clientDraft[field] ?? fallback ?? "";
}

function clearClientDraft() {
  state.clientDraft = {};
  state.skipClientDraftCapture = true;
}

function hasClientDraft() {
  const draft = state.clientDraft || {};
  return Boolean(
    String(draft.name || "").trim()
    || String(draft.contactName || "").trim()
    || String(draft.email || "").trim()
    || String(draft.billingEmail || draft.invoiceEmail || "").trim()
    || (draft.status && draft.status !== "signed")
    || String(draft.ccFullName || "").trim()
    || String(draft.ccEmail || "").trim()
  );
}

function requestDraftValue(field, fallback = "") {
  return state.requestDraft[field] ?? fallback ?? "";
}

function requestDraftList(field, fallback = []) {
  return state.requestDraft[field] || fallback || [];
}

function hasRequestDraft() {
  const draft = state.requestDraft || {};
  return Boolean(
    state.requestClientSelection
    || String(draft.organizationName || "").trim()
    || String(draft.contactName || "").trim()
    || String(draft.contactEmail || "").trim()
    || String(draft.invoiceEmail || "").trim()
    || String(draft.title || "").trim()
    || String(draft.description || "").trim()
    || String(draft.dueDate || "").trim()
    || (draft.status && draft.status !== "new")
    || (draft.services || []).length
    || (draft.assignedProfileIds || []).length
    || (draft.ccContactEmails || []).length
  );
}

function clearRequestDraft() {
  state.requestDraft = {};
  state.requestClientSelection = null;
  state.skipRequestDraftCapture = true;
}

function hasSignatureDraft() {
  const draft = state.signatureDraft || {};
  return Boolean(
    String(draft.clientId || "").trim()
    || String(draft.requestId || "").trim()
    || String(draft.agreementPrompt || "").trim()
    || String(draft.proposalComposerDraft || "").trim()
    || String(draft.uploadedFileName || "").trim()
    || draft.proposalGenerated
    || (draft.proposalMessages || []).length
  );
}

function clearSignatureDraft() {
  const uploadedFileUrl = state.signatureDraft?.uploadedFileUrl;
  const isRetainedUploadedDocument = uploadedFileUrl
    && (state.signatureDocuments || []).some((document) => document.document_url === uploadedFileUrl);
  if (uploadedFileUrl?.startsWith?.("blob:") && !isRetainedUploadedDocument) {
    URL.revokeObjectURL(uploadedFileUrl);
  }
  state.signatureDraft = {};
  state.signatureClientSelection = null;
  state.signatureDocumentKind = "proposal";
}

function teamDraftValue(field, fallback = "") {
  return state.teamDraft[field] ?? fallback ?? "";
}

function teamDraftResponsibilities(member) {
  const draft = state.teamDraft;
  if (Array.isArray(draft.responsibilities)) return draft.responsibilities;
  return Array.isArray(member?.responsibilities) ? member.responsibilities : [];
}

function clearTeamDraft() {
  state.teamDraft = {};
  state.skipTeamDraftCapture = true;
}

function profileDraftValue(field, fallback = "") {
  return state.profileDraft[field] ?? fallback ?? "";
}

function clearProfileDraft() {
  state.profileDraft = {};
  state.skipProfileDraftCapture = true;
}

function publicSignatureDraftValue(field, fallback = "") {
  return state.publicSignatureDraft[field] ?? fallback ?? "";
}

function clearPublicSignatureDraft() {
  state.publicSignatureDraft = {};
}

function requestDraftFromForm(form) {
  const formData = new FormData(form);
  return {
    clientId: String(formData.get("clientId") || ""),
    organizationName: String(formData.get("organizationName") || ""),
    contactName: String(formData.get("contactName") || ""),
    contactEmail: String(formData.get("contactEmail") || ""),
    invoiceEmail: String(formData.get("invoiceEmail") || ""),
    title: String(formData.get("title") || ""),
    description: String(formData.get("description") || ""),
    dueDate: String(formData.get("dueDate") || ""),
    status: String(formData.get("status") || "new"),
    services: formData.getAll("services").map(String),
    assignedProfileIds: formData.getAll("assignedProfileIds").map(String),
    ccContactEmails: formData.getAll("ccContactEmails").map(String)
  };
}

function captureUnsavedFormDrafts() {
  const clientForm = document.getElementById("clientForm");
  if (clientForm && !state.skipClientDraftCapture) {
    const values = Object.fromEntries(new FormData(clientForm));
    state.clientDraft = {
      ...state.clientDraft,
      ...values
    };
  }

  const requestForm = document.getElementById("requestForm");
  if (requestForm && !state.skipRequestDraftCapture) {
    state.requestDraft = requestDraftFromForm(requestForm);
    state.requestClientSelection = state.requestDraft.clientId || null;
  }

  const teamForm = document.getElementById("teamForm");
  if (teamForm && !state.skipTeamDraftCapture) {
    const formData = new FormData(teamForm);
    state.teamDraft = {
      ...Object.fromEntries(formData),
      responsibilities: formData.getAll("responsibilities").map(String)
    };
  }

  const profileForm = document.getElementById("profileForm");
  if (profileForm && !state.skipProfileDraftCapture) {
    state.profileDraft = Object.fromEntries(new FormData(profileForm));
  }

  document.querySelectorAll("[data-client-cc-contact-form]").forEach((form) => {
    const requestId = form.dataset.requestId;
    if (!requestId) return;
    const values = Object.fromEntries(new FormData(form));
    state.ccContactDrafts[requestId] = {
      ...ccContactDraft(requestId),
      name: String(values.name || ""),
      email: String(values.email || "")
    };
  });

  if (!state.skipMessageDraftCapture) {
    document.querySelectorAll("[data-message-draft]").forEach((textarea) => {
      const requestId = textarea.dataset.messageDraft;
      if (requestId) state.messageDrafts[requestId] = textarea.value;
    });
  }

  state.skipClientDraftCapture = false;
  state.skipRequestDraftCapture = false;
  state.skipTeamDraftCapture = false;
  state.skipProfileDraftCapture = false;
  state.skipMessageDraftCapture = false;
}

function ccContactDraft(requestId) {
  return state.ccContactDrafts[requestId] || { name: "", email: "" };
}

function clearCcContactDraft(requestId) {
  if (!requestId) return;
  delete state.ccContactDrafts[requestId];
}

function isConversationPage(page) {
  return page === "messages" || page === "admin-messages";
}

function pageUsesRequestParam(page) {
  return ["messages", "request", "admin-messages", "admin-request-detail"].includes(page);
}

function pageNeedsMessages(page) {
  return isConversationPage(page) || page === "admin-request-detail";
}

function pageNeedsDeliverables(page) {
  return page === "request";
}

function rememberActiveRequest() {
  if (state.activeRequest?.id) {
    localStorage.setItem(LAST_REQUEST_KEY, state.activeRequest.id);
  }
}

function markRequestRead(requestId) {
  if (!requestId) return;
  const messages = state.messagesByRequest[requestId] || [];
  const latestMessage = messages[messages.length - 1];
  const readState = loadReadState();
  readState[requestId] = latestMessage?.created_at || new Date().toISOString();
  saveReadState(readState);
  calculateUnreadCounts();
}

async function setActiveRequest(requestId, { page, markRead = false } = {}) {
  const targetPage = page || state.page;
  state.activeRequest = state.requests.find((request) => request.id === requestId) || state.activeRequest || state.requests[0] || null;
  state.selectedRequestId = state.activeRequest?.id || null;
  rememberActiveRequest();
  if (state.activeRequest && pageNeedsMessages(targetPage)) {
    const activeRequestId = state.activeRequest.id;
    const cachedMessages = state.messagesByRequest[activeRequestId];
    const hasFullMessages = cachedMessages?.every((message) => Object.prototype.hasOwnProperty.call(message, "message"));
    // Keep request switching responsive: message bodies load first, while the
    // slower attachment metadata lookup is hydrated after the conversation is
    // already visible.
    state.messages = hasFullMessages
      ? cachedMessages
      : await loadMessages(activeRequestId, { includeAttachments: false });
    state.messagesByRequest[activeRequestId] = state.messages;
    if (!state.messageAttachmentsLoaded[activeRequestId]) {
      state.messageAttachmentsLoaded[activeRequestId] = "loading";
      loadMessages(activeRequestId)
        .then((messages) => {
          state.messageAttachmentsLoaded[activeRequestId] = true;
          state.messagesByRequest[activeRequestId] = messages;
          if (state.activeRequest?.id === activeRequestId && pageNeedsMessages(state.page)) {
            state.messages = messages;
            render();
          }
        })
        .catch((error) => {
          state.messageAttachmentsLoaded[activeRequestId] = false;
          console.warn(`[${APP_NAME}] Attachment metadata loading failed`, error);
        });
    }
  } else {
    state.messages = state.activeRequest ? (state.messagesByRequest[state.activeRequest.id] || []) : [];
  }
  state.deliverables = state.activeRequest && pageNeedsDeliverables(targetPage)
    ? await loadDeliverables(state.activeRequest.id)
    : [];
  if (markRead && state.activeRequest) markRequestRead(state.activeRequest.id);
  if (page) {
    state.page = page;
    rememberPage();
  }
  syncMessageRealtimeSubscription(targetPage);
}

async function goToPage(page, { requestId, clientId, replace = false, scroll = true } = {}) {
  state.page = page;
  if (clientId) state.selectedClientId = clientId;
  rememberPage();
  if (requestId) {
    await setActiveRequest(requestId, { page, markRead: isConversationPage(page) });
  } else if (isConversationPage(page) && state.activeRequest) {
    await setActiveRequest(state.activeRequest.id, { markRead: true });
  }
  syncMessageRealtimeSubscription(page);
  syncBrowserHistory({ replace });
  render();
  if (scroll) {
    if (isConversationPage(page)) {
      scrollConversationToEnd();
    } else {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }
}

function scrollConversationToEnd({ behavior = "smooth" } = {}) {
  const scrollToEnd = () => {
    document.querySelector("[data-message-end]")?.scrollIntoView({ behavior, block: "end" });
  };
  window.requestAnimationFrame(() => {
    scrollToEnd();
    window.requestAnimationFrame(scrollToEnd);
    window.setTimeout(scrollToEnd, 120);
  });
}

function messageAudioContextInstance() {
  if (messageAudioContext) return messageAudioContext;
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return null;
  messageAudioContext = new AudioContextClass();
  return messageAudioContext;
}

function playMessageNotificationSound() {
  if (!state.messageSoundEnabled || typeof window === "undefined") return;
  try {
    const context = messageAudioContextInstance();
    if (!context) return;
    const start = () => {
      const now = context.currentTime;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(880, now);
      oscillator.frequency.setValueAtTime(660, now + 0.12);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.22, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(now);
      oscillator.stop(now + 0.3);
    };
    if (context.state === "suspended") {
      context.resume().then(start).catch(() => {});
    } else {
      start();
    }
  } catch {
    // Notification audio is an enhancement; a browser audio policy must not
    // interfere with message loading or rendering.
  }
}

function notifyForNewMessages(previousMessages = [], nextMessages = []) {
  const previousIds = new Set(previousMessages.map((message) => message.id).filter(Boolean));
  const newInboundMessages = nextMessages.filter((message) => (
    message?.id && !previousIds.has(message.id) && messageNeedsRead(message)
  ));
  if (!newInboundMessages.length) return;
  playMessageNotificationSound();
}

async function refreshActiveMessages({ markRead = false } = {}) {
  if (!state.activeRequest) return;
  const previousMessages = state.messagesByRequest[state.activeRequest.id] || [];
  state.messages = await loadMessages(state.activeRequest.id);
  state.messagesByRequest[state.activeRequest.id] = state.messages;
  state.messageAttachmentsLoaded[state.activeRequest.id] = true;
  notifyForNewMessages(previousMessages, state.messages);
  if (markRead) markRequestRead(state.activeRequest.id);
  calculateUnreadCounts();
}

function messageCreatedAt(messages = []) {
  return messages.reduce((latest, message) => {
    const createdAt = message.created_at || "";
    return !latest || new Date(createdAt).getTime() > new Date(latest).getTime() ? createdAt : latest;
  }, "");
}

function mergePolledMessages(existingMessages = [], incomingMessages = []) {
  const messagesById = new Map(existingMessages.map((message) => [message.id, message]));
  incomingMessages.forEach((message) => {
    if (message?.id) messagesById.set(message.id, { ...messagesById.get(message.id), ...message });
  });
  return [...messagesById.values()].sort((left, right) => (
    new Date(left.created_at || 0).getTime() - new Date(right.created_at || 0).getTime()
  ));
}

function clearMessageRealtimeSubscription() {
  if (messageRealtimeChannel && supabase) supabase.removeChannel(messageRealtimeChannel);
  messageRealtimeChannel = null;
  messageRealtimeRequestId = "";
}

function syncMessageRealtimeSubscription(page = state.page) {
  const requestId = isConversationPage(page) ? state.activeRequest?.id : "";
  if (!supabase || !requestId) {
    clearMessageRealtimeSubscription();
    return;
  }
  if (requestId === messageRealtimeRequestId) return;

  clearMessageRealtimeSubscription();
  messageRealtimeRequestId = requestId;
  messageRealtimeChannel = supabase
    .channel(`request-messages:${requestId}`)
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "request_messages", filter: `request_id=eq.${requestId}` },
      () => pollActiveMessages()
    )
    .subscribe((status) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        console.warn(`[${APP_NAME}] Message realtime subscription unavailable; using fallback polling.`);
      }
    });
}

function messageListSignature(messages = []) {
  return messages.map((message) => `${message.id}:${message.created_at || ""}`).join("|");
}

async function pollActiveMessages() {
  if (
    messagePollInFlight
    || !state.session
    || state.loading
    || !state.activeRequest
    || !isConversationPage(state.page)
    || document.visibilityState === "hidden"
  ) {
    return;
  }
  messagePollInFlight = true;
  try {
    const requestId = state.activeRequest.id;
    const pageAtStart = state.page;
    const currentMessages = state.messagesByRequest[requestId] || [];
    const incomingMessages = await loadMessages(requestId, {
      after: messageCreatedAt(currentMessages),
      includeAttachments: false
    });
    // The timestamp filter is intentionally inclusive so rows created in the
    // same database millisecond are not skipped. This merge removes duplicates.
    const messages = mergePolledMessages(currentMessages, incomingMessages);
    const previousSignature = messageListSignature(currentMessages);
    const nextSignature = messageListSignature(messages);
    if (previousSignature !== nextSignature) {
      state.messagesByRequest[requestId] = messages;
      if (state.activeRequest?.id !== requestId || state.page !== pageAtStart || !isConversationPage(state.page)) return;
      notifyForNewMessages(currentMessages, messages);
      state.messages = messages;
      markRequestRead(requestId);
      calculateUnreadCounts();
      render();
    }
  } catch (error) {
    console.warn(`[${APP_NAME}] Message polling failed`, error);
  } finally {
    messagePollInFlight = false;
  }
}

async function refreshUnreadCounts({ onlyMissing = false, generation = loadGeneration, allowWhileLoading = false } = {}) {
  if (unreadPollInFlight || !state.session || (!allowWhileLoading && state.loading) || document.visibilityState === "hidden") return;
  const activeConversationRequestId = isConversationPage(state.page) ? state.activeRequest?.id : null;
  const pageAtStart = state.page;
  const requestAtStart = state.activeRequest?.id || null;
  const requestsToLoad = state.requests.filter((request) => (
    request.id !== activeConversationRequestId
    && (!onlyMissing || !state.messagesByRequest[request.id])
  ));
  if (!requestsToLoad.length) return;
  unreadPollInFlight = true;
  try {
    for (let index = 0; index < requestsToLoad.length; index += UNREAD_BATCH_SIZE) {
      const batch = requestsToLoad.slice(index, index + UNREAD_BATCH_SIZE);
      const messageEntries = await Promise.all(batch.map(async (request) => [
        request.id,
        await loadMessageSummary(request.id)
      ]));
      if (generation !== loadGeneration) return;
      messageEntries.forEach(([requestId, messages]) => {
        state.messagesByRequest[requestId] = messages;
      });
    }
    calculateUnreadCounts();
    // Do not replace an active proposal document while it is being reviewed.
    if (
      state.page === pageAtStart
      && (state.activeRequest?.id || null) === requestAtStart
      && !document.querySelector("[data-proposal-preview-document], [data-proposal-viewer-document]")
    ) render();
  } catch (error) {
    console.warn(`[${APP_NAME}] Unable to refresh unread counts`, error);
  } finally {
    unreadPollInFlight = false;
  }
}

async function returnToSignInAfterLoadFailure(error, context = "Account loading", { keepCurrentPortal = false } = {}) {
  console.error(`[${APP_NAME}] ${context}`, error);
  if (keepCurrentPortal && state.profile) {
    state.loading = false;
    state.loadError = "";
    render();
    return;
  }
  state.loading = false;
  state.loadError = error?.message || "Account data could not be loaded.";
  render();
}

async function boot() {
  const generation = ++loadGeneration;
  const recoveryFlow = isPasswordRecoveryFlow();
  try {
    if (state.publicSignatureToken) {
      try {
        state.session = await withTimeout(getSession(), "Session check");
        state.publicSignature = await withTimeout(loadSignatureByToken(state.publicSignatureToken), "Signature document loading");
        state.publicSignatureError = "";
      } catch (error) {
        console.warn(`[${APP_NAME}] Signature link loading`, error);
        state.publicSignature = null;
        state.publicSignatureError = error?.message || "This signing link could not be loaded. Please request a fresh link.";
      }
      state.loading = false;
      render();
      return;
    }
    state.session = recoveryFlow
      ? await withTimeout(completePasswordRecoverySession(), "Password reset session")
      : await withTimeout(getSession(), "Session check");
    if (state.session) {
      if (recoveryFlow) {
        state.authView = "reset-password";
        state.loading = false;
        render();
        return;
      }
      await withTimeout(loadPortalData(), "Account data loading");
      await restorePageAfterPortalLoad();
      syncBrowserHistory({ replace: true });
    } else if (recoveryFlow) {
      state.authView = "reset-password";
    }
  } catch (error) {
    if (recoveryFlow) {
      console.warn(`[${APP_NAME}] Password reset session setup`, error);
      state.authView = "reset-password";
      state.loadError = "";
      showToast("Enter your new password to continue. If this fails, request a fresh reset link.");
    } else {
      await returnToSignInAfterLoadFailure(error, "Initial account loading");
    }
  } finally {
    if (generation !== loadGeneration) return;
    state.loading = false;
    render();
  }
}

async function loadPortalData() {
  state.profile = await loadProfile();
  state.clientPortalDisabled = state.profile?.role === "client" && !CLIENT_PORTAL_ENABLED;
  if (state.clientPortalDisabled) return;
  const [
    loadedRequests,
    requestAssignments,
    requestClientContacts,
    clientContacts,
    clients,
    team,
    history,
    signatureDocuments
  ] = await Promise.all([
    loadRequests(),
    (isInternal() || state.profile?.role === "client") ? safeLoad("Request assignment loading", loadRequestAssignments, []) : Promise.resolve([]),
    (canAccessManagementPages() || state.profile?.role === "client") ? safeLoad("Request contact loading", loadRequestClientContacts, []) : Promise.resolve([]),
    canAccessManagementPages() ? safeLoad("Client contact loading", loadClientContacts, []) : Promise.resolve([]),
    isInternal() ? safeLoad("Client loading", loadClients, []) : Promise.resolve([]),
    (isInternal() || state.profile?.role === "client") ? safeLoad("Team loading", loadTeam, []) : Promise.resolve([]),
    isInternal() ? safeLoad("History loading", loadClosedRequests, null) : Promise.resolve(null),
    safeLoad("Signature document loading", loadSignatureDocuments, [])
  ]);
  state.requestAssignments = requestAssignments;
  state.requestClientContacts = requestClientContacts;
  state.clientContacts = clientContacts;
  state.signatureDocuments = signatureDocuments;
  if (isInternal() && !canAccessManagementPages()) {
    state.requests = loadedRequests.filter((request) => state.requestAssignments.some((assignment) => (
      assignment.request_id === request.id && assignment.profile_id === state.profile.id
    )));
  } else if (state.profile?.role === "client"
    && normalizeEmail(state.profile.email) !== normalizeEmail(state.profile.clients?.primary_contact_email)) {
    state.requests = loadedRequests.filter((request) => state.requestClientContacts.some((contact) => (
      contact.request_id === request.id
      && (contact.profile_id === state.profile.id || normalizeEmail(contact.email) === normalizeEmail(state.profile.email))
    )));
  } else {
    state.requests = loadedRequests;
  }
  state.clients = clients;
  state.team = team;
  const lastRequestId = localStorage.getItem(LAST_REQUEST_KEY);
  state.activeRequest = state.requests.find((request) => request.id === lastRequestId)
    || state.requests.find((request) => !isTerminalRequestStatus(request.status))
    || state.requests[0]
    || null;
  state.selectedRequestId = state.activeRequest?.id || null;
  state.history = isInternal() ? (history || state.requests) : state.requests;
  state.messagesByRequest = {};
  state.messageAttachmentsLoaded = {};

  if (state.activeRequest) {
    calculateUnreadCounts();
    state.messages = [];
    state.deliverables = [];
  } else {
    state.messages = [];
    state.deliverables = [];
    calculateUnreadCounts();
  }

  refreshUnreadCounts({ onlyMissing: true, generation: loadGeneration, allowWhileLoading: true });
}

function renderSignIn() {
  root.innerHTML = `
    <main class="signin-shell">
      <form class="signin-card" id="signinForm">
        ${brandLogo("signin")}
        <h1>Sign In</h1>
        <p class="helper">Use your email and password to sign in.</p>
          <label class="field">
            <span>Email Address</span>
            <input name="email" type="email" autocomplete="email" required />
          </label>
          <label class="field">
            <span>Password</span>
            <input name="password" type="password" autocomplete="current-password" required />
          </label>
          <label class="password-toggle">
            <input type="checkbox" data-toggle-password="password" />
            <span>Show Password</span>
          </label>
        <button class="primary" type="submit">Sign In</button>
        <div class="signin-actions">
          <button class="link-button" type="button" data-action="forgot-password">Forgot Password?</button>
        </div>
      </form>
      ${toastHtml()}
    </main>
  `;

  attachSignInEvents();
}

function attachSignInEvents() {
  document.getElementById("signinForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const session = await signInWithPassword(values.email, values.password);
      if (session?.user) {
        state.authView = "signin";
        await completeSignIn(session);
        return;
      }
      showToast(`Signed in to ${APP_NAME}.`);
    } catch (error) {
      showAppError(error);
    }
  });

  document.querySelector("[data-action='forgot-password']")?.addEventListener("click", () => {
    state.authView = "forgot-password";
    render();
  });

  attachPasswordToggles();
}

function renderForgotPassword() {
  root.innerHTML = `
    <main class="signin-shell">
      <form class="signin-card" id="forgotPasswordForm">
        ${brandLogo("signin")}
        <h1>Reset Password</h1>
        <p class="helper">Enter your account email address. We’ll send a secure password reset link.</p>
        <label class="field">
          <span>Email Address</span>
          <input name="email" type="email" autocomplete="email" required />
        </label>
        <div class="auth-actions">
          <button class="primary" type="submit">Send Reset Link</button>
          <button class="secondary" type="button" data-action="back-to-signin">Back to Sign In</button>
        </div>
      </form>
      ${toastHtml()}
    </main>
  `;

  document.getElementById("forgotPasswordForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    try {
      await sendPasswordReset(values.email);
      showToast("Password reset email sent. Check your inbox.");
    } catch (error) {
      showAppError(error);
    }
  });

  document.querySelector("[data-action='back-to-signin']").addEventListener("click", () => {
    state.authView = "signin";
    render();
  });
}

function renderResetPassword() {
  root.innerHTML = `
    <main class="signin-shell">
      <form class="signin-card" id="resetPasswordForm">
        ${brandLogo("signin")}
        <h1>Set New Password</h1>
        <p class="helper">Enter and confirm your new password.</p>
        <label class="field">
          <span>New Password</span>
          <input name="password" type="password" autocomplete="new-password" minlength="8" required />
        </label>
        <label class="field">
          <span>Confirm Password</span>
          <input name="confirmPassword" type="password" autocomplete="new-password" minlength="8" required />
        </label>
        <label class="password-toggle">
          <input type="checkbox" data-toggle-password="password,confirmPassword" />
          <span>Show Password</span>
        </label>
        <button class="primary" type="submit">Update Password</button>
      </form>
      ${toastHtml()}
    </main>
  `;

  document.getElementById("resetPasswordForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    if (values.password !== values.confirmPassword) {
      showToast("Passwords do not match.");
      return;
    }
    try {
      await updatePassword(values.password);
      clearPasswordRecoveryUrl();
      await signOut();
      resetSessionState();
      renderSignIn();
      showToast("Password updated. Please sign in with your new password.");
    } catch (error) {
      showAppError(error);
    }
  });

  attachPasswordToggles();
}

async function completeSignIn(session) {
  state.session = session;
  state.loading = true;
  state.loadError = "";
  render();
  if (state.publicSignatureToken) {
    try {
      state.publicSignature = await loadSignatureByToken(state.publicSignatureToken);
      state.publicSignatureError = "";
      state.loading = false;
      showToast(`Signed in to ${APP_NAME}.`);
      render();
      return;
    } catch (error) {
      state.publicSignature = null;
      state.publicSignatureError = error?.message || "This signing link could not be loaded. Please request a fresh link.";
      state.loading = false;
      render();
      return;
    }
  }
  await loadPortalData();
  state.loading = false;
  state.page = defaultPage();
  showToast(`Signed in to ${APP_NAME}.`);
  render();
}

function isAdmin() {
  return managementRoles.includes(state.profile?.role);
}

function isInternal() {
  return internalRoles.includes(state.profile?.role);
}

function canAccessManagementPages() {
  return managementRoles.includes(state.profile?.role);
}

function canManageTeam() {
  return managementRoles.includes(state.profile?.role);
}

function canManageRequests() {
  return managementRoles.includes(state.profile?.role);
}

function canManageClients() {
  return managementRoles.includes(state.profile?.role);
}

function canDelete() {
  return state.profile?.role === "owner";
}

function navHtml() {
  if (isInternal()) return adminNavHtml();

  const unreadCount = totalUnreadCount();
  return `
    <header class="topbar">
      <div class="topbar-inner">
        ${brandLogo("nav")}
        <nav class="nav client-nav" aria-label="Client portal">
          ${navButton("dashboard", "Dashboard")}
          ${navButton("messages", `Messages ${unreadCount ? `<span class="count">${unreadCount}</span>` : ""}`)}
          ${navButton("account", "Account")}
        </nav>
      </div>
    </header>
  `;
}

function renderClientPortalDisabled() {
  return `
    <main class="signin-shell">
      <section class="signin-card">
        ${brandLogo("signin")}
        <h1>Email communication is enabled</h1>
        <p class="helper">The client portal is temporarily paused. Please use your email conversation with Accessible.org for messages and replies.</p>
        <p class="helper">Your account and request history remain safely stored.</p>
        <button class="secondary" type="button" data-action="logout">Sign Out</button>
      </section>
      ${toastHtml()}
    </main>
  `;
}

function adminNavHtml() {
  const canManage = canAccessManagementPages();
  return `
    <header class="topbar admin-topbar">
      <div class="topbar-inner admin-topbar-inner">
        ${brandLogo("nav")}
        <nav class="nav" aria-label="Admin portal">
          ${navButton("admin-dashboard", "Dashboard")}
          ${navButton("admin-requests", "Leads")}
          ${canManage ? navButton("admin-clients", "Clients") : ""}
          ${navButton("admin-messages", `Messages ${totalUnreadCount() ? `<span class="count">${totalUnreadCount()}</span>` : ""}`)}
          ${navButton("admin-documents", "Proposals")}
          ${navButton("admin-mnda", "MNDA")}
          ${navButton("admin-team", "Team")}
          ${navButton("admin-settings", "Settings")}
          <button class="nav-logout" data-action="logout">Logout</button>
        </nav>
      </div>
    </header>
  `;
}

function navButton(page, label) {
  return `<button class="${state.page === page ? "active" : ""}" data-page="${page}">${label}</button>`;
}

function brandLogo(variant = "nav") {
  return `
    <div class="brand brand-logo brand-logo-${variant}" aria-label="${APP_NAME}">
      <span class="brand-mark" aria-hidden="true">
        <span class="brand-ticket"></span>
        <span class="brand-chat"></span>
      </span>
      <span class="brand-copy">
        <strong>${APP_NAME}</strong>
      </span>
    </div>
  `;
}

function requestTitle() {
  return state.activeRequest?.title || "No Active Request";
}

function organizationName() {
  return state.profile?.clients?.name || "Client Organization";
}

function clientName(clientId) {
  return state.clients.find((client) => client.id === clientId)?.name || organizationName();
}

function clientPrimaryContactName(clientId) {
  const client = state.clients.find((item) => item.id === clientId);
  return client?.primary_contact_name || state.profile?.clients?.primary_contact_name || state.profile?.full_name || "Client";
}

function clientContactLine(clientId) {
  const client = state.clients.find((item) => item.id === clientId);
  const name = client?.primary_contact_name || state.profile?.clients?.primary_contact_name || state.profile?.full_name || "Primary Contact";
  const email = client?.primary_contact_email || state.profile?.clients?.primary_contact_email || state.profile?.email || "-";
  return `${name} · ${email}`;
}

function organizationContacts(clientId) {
  const client = state.clients.find((item) => item.id === clientId);
  const primaryEmail = normalizeEmail(client?.primary_contact_email);
  const contacts = [
    ...clientContactsForOrganization(clientId),
    ...state.team
  ];
  const uniqueContacts = new Map();
  contacts.forEach((contact) => {
    const email = normalizeEmail(contact.email);
    if (!email || email === primaryEmail || uniqueContacts.has(email)) return;
    uniqueContacts.set(email, {
      ...contact,
      full_name: contact.full_name || contact.name || email
    });
  });
  return [...uniqueContacts.values()]
    .sort((left, right) => String(left.full_name || "").localeCompare(String(right.full_name || "")));
}

function clientContactsForOrganization(clientId) {
  const client = state.clients.find((item) => item.id === clientId);
  const primaryEmail = normalizeEmail(client?.primary_contact_email);
  const contacts = state.clientContacts.filter((contact) => contact.client_id === clientId);
  const uniqueContacts = new Map();
  contacts.forEach((contact) => {
    const email = normalizeEmail(contact.email);
    if (!email || email === primaryEmail || uniqueContacts.has(email)) return;
    uniqueContacts.set(email, {
      ...contact,
      full_name: contact.full_name || contact.name || email
    });
  });
  return [...uniqueContacts.values()]
    .sort((left, right) => String(left.full_name || "").localeCompare(String(right.full_name || "")));
}

function assignableTeamMembers() {
  return state.team.filter((member) => member.role !== "client");
}

function assignedProfileIdsForRequest(requestId) {
  return state.requestAssignments
    .filter((assignment) => assignment.request_id === requestId)
    .map((assignment) => assignment.profile_id);
}

function assignedPeopleText(requestId) {
  const assignedIds = new Set(assignedProfileIdsForRequest(requestId));
  const names = state.team
    .filter((member) => assignedIds.has(member.id))
    .map((member) => member.full_name);
  return names.length ? names.join(", ") : "Not Assigned";
}

function clientContactsForRequest(requestId) {
  return state.requestClientContacts.filter((contact) => contact.request_id === requestId);
}

function requestCcPanel(request = state.activeRequest) {
  if (!request) return "";
  const contacts = clientContactsForRequest(request.id);
  const draft = ccContactDraft(request.id);
  return `
    <section class="card request-cc-panel">
      <p class="section-label">CC Contacts</p>
      <div class="cc-contact-list">
        ${contacts.map((contact) => `
          <div class="cc-contact-row">
            <div class="cc-contact-details">
              <strong>${escapeHtml(contact.name || contact.email)}</strong>
              <span>${escapeHtml(contact.email)}</span>
            </div>
            <button class="danger-link small-action" type="button" data-remove-request-cc-contact data-request-id="${escapeHtml(request.id)}" data-contact-id="${escapeHtml(contact.id)}">Remove</button>
          </div>
        `).join("") || `<p class="helper">No CC contacts added yet.</p>`}
      </div>
      <form class="mini-form" data-client-cc-contact-form data-request-id="${escapeHtml(request.id)}">
        <label>
          Name
          <input name="name" type="text" placeholder="Contact name" value="${escapeHtml(draft.name)}" />
        </label>
        <label>
          Email
          <input name="email" type="email" placeholder="contact@example.com" value="${escapeHtml(draft.email)}" required />
        </label>
        <div class="form-actions">
          <button class="primary small-action" type="submit">Add CC</button>
          <button class="secondary small-action" type="button" data-cancel-request-cc-contact>Cancel</button>
        </div>
      </form>
    </section>
  `;
}

function ccContactCheckboxes(clientId, selectedContacts = []) {
  const contacts = organizationContacts(clientId);
  const selectedEmails = new Set(selectedContacts.map((contact) => normalizeEmail(contact.email)));
  const client = state.clients.find((item) => item.id === clientId);
  const selectedSummary = contacts
    .filter((contact) => selectedEmails.has(normalizeEmail(contact.email)))
    .map((contact) => contact.full_name || contact.email)
    .join(", ");
  return `
    <div class="field wide service-dropdown cc-dropdown" data-cc-dropdown>
      <span>CC Contacts</span>
      <button class="service-dropdown-toggle" type="button" data-action="toggle-cc-contacts" aria-expanded="false" ${clientId ? "" : "disabled"}>
        <span data-cc-summary>${selectedSummary ? escapeHtml(selectedSummary) : "Select CC Contacts"}</span>
        <span aria-hidden="true">▾</span>
      </button>
      <div class="service-dropdown-menu" data-cc-menu hidden>
        ${contacts.map((contact) => `
          <label>
            <input type="checkbox" name="ccContactEmails" value="${escapeHtml(contact.email)}" data-cc-name="${escapeHtml(contact.full_name || contact.email)}" ${selectedEmails.has(normalizeEmail(contact.email)) ? "checked" : ""} />
            <span>${escapeHtml(contact.full_name || contact.email)} · ${escapeHtml(contact.email)}</span>
          </label>
        `).join("") || `<p class="helper">No additional contacts for ${escapeHtml(client?.name || "this organization")} yet. Add contacts from Client Management first.</p>`}
        <button class="secondary small-action" type="button" data-action="close-cc-contacts">Done</button>
      </div>
      <small class="helper">${clientId ? "Select one or more client or team contacts for this request." : "Create the lead first, then edit it to add CC contacts."}</small>
    </div>
  `;
}

function assignmentCheckboxes(selectedIds = []) {
  const selected = new Set(selectedIds);
  const people = assignableTeamMembers();
  return `
    <div class="field wide service-dropdown assignment-dropdown" data-assignment-dropdown>
      <span>Tagged Team Members</span>
      <button class="service-dropdown-toggle" type="button" data-action="toggle-assignments" aria-expanded="false">
        <span data-assignment-summary>${selected.size ? escapeHtml(people.filter((member) => selected.has(member.id)).map((member) => member.full_name).join(", ")) : "Select Team Members"}</span>
        <span aria-hidden="true">▾</span>
      </button>
      <div class="service-dropdown-menu" data-assignment-menu hidden>
        ${people.map((member) => `
          <label>
            <input type="checkbox" name="assignedProfileIds" value="${member.id}" data-assignment-name="${escapeHtml(member.full_name)}" ${selected.has(member.id) ? "checked" : ""} />
            <span>${escapeHtml(member.full_name)} · ${escapeHtml(roleLabel(member.role))}</span>
          </label>
        `).join("") || `<p class="helper">Add developer/reviewer/assignee team members first, then tag them here.</p>`}
        <button class="secondary small-action" type="button" data-action="close-assignments">Done</button>
      </div>
    </div>
  `;
}

function displayRequestNumber(request) {
  const storedNumber = String(request?.request_number || "").trim();
  if (/^REQ-\d{1,3}$/i.test(storedNumber)) return storedNumber.toUpperCase();

  const relatedRequests = [...state.requests, ...state.history]
    .filter((item, index, list) => item.client_id === request?.client_id && list.findIndex((other) => other.id === item.id) === index)
    .sort((left, right) => new Date(left.created_at || 0).getTime() - new Date(right.created_at || 0).getTime());
  const requestIndex = relatedRequests.findIndex((item) => item.id === request?.id);
  return requestIndex >= 0 ? `REQ-${requestIndex + 1}` : storedNumber || "REQ-1";
}

function adminDashboardPage() {
  const activeClients = new Set(state.requests.filter(isActiveClientRequest).map((request) => request.client_id).filter(Boolean));
  const openLeads = state.requests.filter(isLeadRequest);
  const permissionText = canAccessManagementPages()
    ? "management permissions."
    : `${roleLabel(state.profile.role)} access.`;
  return `
    <section class="admin-page">
      <div class="admin-heading">
        <div>
          <h1>Dashboard</h1>
          <p class="subtitle">Overview of active clients, open leads, and recent activity. Signed in as ${escapeHtml(state.profile.full_name)} · ${escapeHtml(permissionText)}</p>
        </div>
      </div>
      <div class="metric-grid">
        ${canAccessManagementPages() ? metricCard("Active Clients", activeClients.size) : ""}
        ${metricCard("Open Leads", openLeads.length)}
        ${metricCard("Access", roleLabel(state.profile.role))}
      </div>
      <section class="card">
        <p class="section-label">Recent Activity</p>
        ${adminRequestRows(state.requests, { source: "dashboard" })}
      </section>
      ${!canAccessManagementPages() && (state.profile?.must_change_password || state.showPasswordForm) ? passwordSection("Password and Account") : ""}
    </section>
  `;
}

function metricCard(label, value) {
  return `<section class="card metric-card"><span>${label}</span><strong>${value}</strong></section>`;
}

function clientStatusOptions(selected) {
  const selectedStatus = clientStatusKey(selected || "signed");
  return ["signed", "unsigned"].map((status) => (
    `<option value="${status}" ${selectedStatus === status ? "selected" : ""}>${status === "signed" ? "Signed" : "Unsigned"}</option>`
  )).join("");
}

function requestStatusOptions(selected) {
  const selectedStatus = workflowStatusKey(selected);
  return [
    "new",
    "scoping",
    "agreement",
    "payment",
    "in_progress",
    "validation",
    "closed",
    "cancelled"
  ].map((status) => (
    `<option value="${status}" ${selectedStatus === status ? "selected" : ""}>${statusLabel(status)}</option>`
  )).join("");
}

function clientStatusBar(clients = state.clients) {
  const counts = ["signed", "unsigned"].map((status) => ({
    status,
    count: clients.filter((client) => clientStatusKey(client.status) === status).length
  }));

  return `
    <div class="status-bar">
      ${counts.map((item) => `
        <div class="status-segment ${item.status}">
          <span>${item.status === "signed" ? "Signed" : "Unsigned"}</span>
          <strong>${item.count}</strong>
        </div>
      `).join("")}
    </div>
  `;
}

function adminClientsPage() {
  const editingClient = state.clients.find((client) => client.id === state.editingClientId);
  const clientStatus = editingClient?.status || clientDraftValue("status", "signed");
  const showClientForm = Boolean(state.clientFormOpen || editingClient || hasClientDraft());
  const editingClientContacts = editingClient ? clientContactsForOrganization(editingClient.id) : [];
  const clients = state.clients.filter(isClientRecord);
  return `
    <section class="admin-page">
      <div class="admin-heading">
        <div>
          <h1>Client Management</h1>
          <p class="subtitle">Signed organizations appear here automatically after their agreement is completed.</p>
        </div>
        ${canManageClients() ? `<button class="primary" type="button" data-show-client-form>Add Client</button>` : ""}
      </div>
      ${showClientForm ? `<section class="card">
        <p class="section-label">${editingClient ? "Edit Client" : "Add Client"}</p>
        <form class="admin-form" id="clientForm">
          <label class="field"><span>Organization</span><input name="name" value="${escapeHtml(clientDraftValue("name", editingClient?.name || ""))}" required /></label>
          <label class="field"><span>Primary Contact</span><input name="contactName" value="${escapeHtml(clientDraftValue("contactName", editingClient?.primary_contact_name || ""))}" required /></label>
          <label class="field"><span>Primary Contact Email</span><input name="email" type="email" value="${escapeHtml(clientDraftValue("email", editingClient?.primary_contact_email || ""))}" required /></label>
          <label class="field"><span>Invoice Email (optional)</span><input name="invoiceEmail" type="email" value="${escapeHtml(clientDraftValue("invoiceEmail", editingClient?.billing_email || ""))}" /></label>
          <label class="field"><span>Status</span><select name="status">${clientStatusOptions(clientStatus)}</select></label>
          <p class="section-label cc-contact-heading wide">Add CC Contact</p>
          <label class="field"><span>Contact Name</span><input name="ccFullName" value="${escapeHtml(clientDraftValue("ccFullName", ""))}" /></label>
          <label class="field"><span>Email</span><input name="ccEmail" type="email" value="${escapeHtml(clientDraftValue("ccEmail", ""))}" /></label>
          <small class="helper wide">${editingClient ? `Optional: add one CC contact for ${escapeHtml(editingClient.name)} while updating this client.` : "Optional: add one CC contact while creating this client."} New contacts receive an account setup email.</small>
          <div class="form-actions wide client-form-actions">
            <button class="primary" type="submit">${editingClient ? "Update Client" : "Create Client"}</button>
            <button class="secondary" type="button" data-cancel-client-edit>${editingClient ? "Cancel Edit" : "Close"}</button>
          </div>
        </form>
      </section>` : ""}
      ${editingClient ? `
        <section class="card">
          <p class="section-label">CC Contacts</p>
          <p class="helper">Saved CC contacts for ${escapeHtml(editingClient.name)}. You can add more than one CC contact.</p>
          <div class="cc-contact-list existing-cc-contacts">
            ${editingClientContacts.map((contact) => `
              <div class="cc-contact-row">
                <div class="cc-contact-details">
                  <strong>${escapeHtml(contact.full_name || contact.email)}</strong>
                  <span>${escapeHtml(contact.email)}</span>
                </div>
                <button class="danger-link small-action" type="button" data-remove-client-contact data-contact-id="${escapeHtml(contact.id)}" data-contact-name="${escapeHtml(contact.full_name || contact.email)}">Remove</button>
              </div>
            `).join("") || `<p class="helper">No CC contacts added for this organization yet.</p>`}
          </div>
        </section>
      ` : ""}
      <section class="card">
        <p class="section-label">Client List</p>
        ${clientStatusBar(clients)}
        ${clients.map((client) => `
          <div class="admin-row clickable-row" data-open-client="${client.id}">
            <div>
              <strong>${escapeHtml(client.name)}</strong>
              <span>Primary: ${escapeHtml(client.primary_contact_name || "-")} · ${escapeHtml(client.primary_contact_email || "-")}</span>
            </div>
            <div class="row-actions">
              <span class="status-pill">${clientStatusKey(client.status) === "signed" ? "Signed" : "Unsigned"}</span>
              <button class="secondary small-action" data-edit-client="${client.id}">Edit</button>
              ${canDelete() ? `<button class="danger-link" data-delete-client="${client.id}">Delete</button>` : ""}
            </div>
          </div>
        `).join("") || `<p class="helper">No signed clients yet. Signed leads will appear here automatically.</p>`}
      </section>
    </section>
  `;
}

function adminClientDetailPage() {
  const visibleClients = state.clients.filter(isClientRecord);
  const client = visibleClients.find((item) => item.id === state.selectedClientId) || visibleClients[0];
  if (!client) return emptyCard("Client Not Found", "The selected client is no longer available.");

  const contacts = clientContactsForOrganization(client.id);
  const clientRequests = state.requests.filter((request) => request.client_id === client.id && isActiveClientRequest(request));
  return `
    <section class="admin-page">
      <button class="secondary back-button" data-page="admin-clients">Back to Clients</button>
      <div class="admin-heading">
        <div>
          <p class="section-label green">Client Details</p>
          <h1>${escapeHtml(client.name)}</h1>
          <p class="subtitle">${escapeHtml(client.primary_contact_name || "-")} · ${escapeHtml(client.primary_contact_email || "-")}</p>
        </div>
        <div class="row-actions">
          <button class="secondary" data-edit-client="${client.id}">Edit Client</button>
          ${canDelete() ? `<button class="danger-link" data-delete-client="${client.id}">Delete</button>` : ""}
        </div>
      </div>
      <div class="detail-grid">
        <section class="card">
          <p class="section-label">Organization</p>
          ${accountRow("Organization", client.name)}
          ${accountRow("Primary Contact", client.primary_contact_name)}
          ${accountRow("Primary Email", client.primary_contact_email)}
          ${accountRow("Invoice Email", client.billing_email)}
          ${accountRow("Status", clientStatusKey(client.status) === "signed" ? "Signed" : "Unsigned")}
          ${accountRow("Created", formatDate(client.created_at))}
        </section>
        <section class="card">
          <p class="section-label">CC Contacts</p>
          ${contacts.map((contact) => `
            <div class="list-row cc-contact-row">
              <div>
                <strong>${escapeHtml(contact.full_name || contact.email)}</strong>
                <span>${escapeHtml(contact.email)}</span>
              </div>
              <button class="danger-link small-action" type="button" data-remove-client-contact data-contact-id="${escapeHtml(contact.id)}" data-contact-name="${escapeHtml(contact.full_name || contact.email)}">Remove</button>
            </div>
          `).join("") || `<p class="helper">No CC contacts added for this organization yet.</p>`}
        </section>
        <section class="card">
          <p class="section-label">Leads and Work</p>
          ${clientRequests.map((request) => `
            <div class="list-row clickable-row" data-open-request="${request.id}">
              <strong>${escapeHtml(request.title || "Untitled work")}</strong>
              <span>${escapeHtml(lifecycleStageLabel(request))} · Due ${formatDate(request.due_date)}</span>
            </div>
          `).join("") || `<p class="helper">No requests for this client yet.</p>`}
        </section>
      </div>
    </section>
  `;
}

function adminRequestsPage() {
  const editingRequest = state.requests.find((request) => request.id === state.editingRequestId);
  const requestStatus = requestDraftValue("status", editingRequest?.status || "new");
  const selectedAssignees = requestDraftList("assignedProfileIds", editingRequest ? assignedProfileIdsForRequest(editingRequest.id) : []);
  const selectedClientId = state.requestClientSelection || requestDraftValue("clientId", editingRequest?.client_id || "");
  const selectedCcContacts = editingRequest
    ? clientContactsForRequest(editingRequest.id)
    : organizationContacts(selectedClientId).filter((contact) => (
      requestDraftList("ccContactEmails").map(normalizeEmail).includes(normalizeEmail(contact.email))
    ));
  const selectedServicesText = requestDraftList("services", requestServices(editingRequest || {})).join(", ");
  const showRequestForm = Boolean(state.requestFormOpen || editingRequest || hasRequestDraft());
  const leadClient = editingRequest ? state.clients.find((client) => client.id === editingRequest.client_id) : null;
  const leadRequests = state.requests.filter(isLeadRequest);
  return `
    <section class="admin-page">
      <div class="admin-heading">
        <div>
          <h1>Lead Management</h1>
          <p class="subtitle">Track organizations from New Lead through proposal and signing, then continue the same record as client work.</p>
        </div>
        ${canManageRequests() ? `<button class="primary" type="button" data-show-request-form>Add Lead</button>` : ""}
      </div>
      ${canManageRequests() ? `
        ${showRequestForm ? `<section class="card">
          <p class="section-label">${editingRequest ? "Edit Lead / Work Item" : "Create Lead"}</p>
          <form class="admin-form" id="requestForm">
            <label class="field"><span>Organization</span><input name="organizationName" value="${escapeHtml(requestDraftValue("organizationName", leadClient?.name || ""))}" required /></label>
            <label class="field"><span>Primary Contact</span><input name="contactName" value="${escapeHtml(requestDraftValue("contactName", leadClient?.primary_contact_name || ""))}" required /></label>
            <label class="field"><span>Primary Contact Email</span><input name="contactEmail" type="email" value="${escapeHtml(requestDraftValue("contactEmail", leadClient?.primary_contact_email || ""))}" required /></label>
            ${!editingRequest ? `<label class="field"><span>Invoice Email (optional)</span><input name="invoiceEmail" type="email" value="${escapeHtml(requestDraftValue("invoiceEmail"))}" /></label>` : ""}
            <label class="field"><span>Request / Email Subject</span><input name="title" value="${escapeHtml(requestDraftValue("title", editingRequest?.title || ""))}" required /></label>
            <label class="field wide"><span>Description</span><input name="description" value="${escapeHtml(requestDraftValue("description", editingRequest?.description || ""))}" /></label>
            ${ccContactCheckboxes(selectedClientId, selectedCcContacts)}
            ${serviceCheckboxes(selectedServicesText)}
            ${assignmentCheckboxes(selectedAssignees)}
            <label class="field"><span>Due Date</span><input name="dueDate" type="date" value="${escapeHtml(requestDraftValue("dueDate", editingRequest?.due_date || ""))}" /></label>
            <label class="field"><span>Status</span><select name="status">${requestStatusOptions(requestStatus)}</select></label>
            <div class="form-actions wide request-form-actions">
              <button class="primary" type="submit">${editingRequest ? "Update Lead" : "Create Lead"}</button>
              <button class="secondary" type="button" data-cancel-request-edit>${editingRequest ? "Cancel Edit" : "Close"}</button>
            </div>
          </form>
        </section>` : ""}
      ` : `
        <section class="card">
          <p class="section-label">Lead Queue</p>
          <p class="helper">You can view lead details and continue conversations. Lead creation, edits, and deletion are available only to Admin and Project Manager.</p>
        </section>
      `}
      <section class="card">
        <p class="section-label">Lead List</p>
        ${adminRequestRows(canManageRequests() ? leadRequests : state.requests)}
      </section>
    </section>
  `;
}

function adminRequestRows(requests, { source = "requests" } = {}) {
  return requests.map((request) => `
    <div class="admin-row clickable-row" data-open-request="${request.id}">
      <div>
        <strong class="request-client-line">${escapeHtml(clientName(request.client_id))}</strong>
        <span class="request-contact-line">${escapeHtml(clientContactLine(request.client_id))}</span>
        <span class="request-number-line">${escapeHtml(displayRequestNumber(request))}</span>
        <span class="request-title-line">
          <span>${escapeHtml(request.title || "Untitled work")}</span>
          <span class="request-status-text">${escapeHtml(lifecycleStageLabel(request))}</span>
        </span>
        <span class="request-summary-line">${escapeHtml(String(request.description || servicesText(request)).split(/\s+/).slice(0, 18).join(" "))}</span>
        <span class="request-meta-line">Services: ${escapeHtml(servicesText(request))} · Due ${formatDate(request.due_date)}</span>
        ${isInternal() ? `<span class="assigned-line">Tagged: ${escapeHtml(assignedPeopleText(request.id))}</span>` : ""}
      </div>
      <div class="row-actions">
        ${requestUnreadBadge(request.id)}
        ${canManageRequests() ? `<button class="secondary small-action" data-edit-request="${request.id}">Edit</button>` : ""}
        ${canDelete() ? `<button class="danger-link" data-delete-request="${request.id}">Delete</button>` : ""}
      </div>
    </div>
  `).join("") || `<p class="helper">No leads or work items yet.</p>`;
}

function adminRequestDetailPage() {
  const request = state.requests.find((item) => item.id === state.selectedRequestId) || state.activeRequest;
  if (!request) return emptyCard("Request Not Found", "The selected request is no longer available.");

  const requestMessages = state.messages.filter((message) => message.request_id === request.id);
  return `
    <section class="admin-page">
      <button class="secondary back-button" data-page="admin-requests">Back to Leads</button>
      <div class="admin-heading">
        <div>
          <p class="section-label green">${escapeHtml(lifecycleStageLabel(request))}</p>
          <h1>${escapeHtml(request.title)}</h1>
          <p class="subtitle">${escapeHtml(displayRequestNumber(request))} · ${escapeHtml(clientName(request.client_id))} · ${escapeHtml(request.service_type || "Service")}</p>
        </div>
        <div class="row-actions">
          ${canManageRequests() ? `<button class="secondary" data-edit-request="${request.id}">Edit Lead</button>` : ""}
          ${canDelete() ? `<button class="danger-link" data-delete-request="${request.id}">Delete</button>` : ""}
        </div>
      </div>
      <div class="detail-grid request-detail-stack">
        <section class="card">
          <p class="section-label">Request Details</p>
          ${accountRow("Client", clientName(request.client_id))}
          ${accountRow("Request Code", displayRequestNumber(request))}
          ${accountRow("Stage", lifecycleStageLabel(request))}
          ${accountRow("Tagged Team", assignedPeopleText(request.id))}
          ${accountRow("Due Date", formatDate(request.due_date))}
          ${accountRow("Created", formatDate(request.created_at))}
          <p class="card-note">${escapeHtml(request.description || "No description added.")}</p>
        </section>
        ${statusTracker(request)}
        ${requestCcPanel(request)}
        <section class="card">
          <p class="section-label">Conversation Summary</p>
          <p class="helper">Showing the latest 4 messages. Open the full conversation to see everything.</p>
          ${requestMessages.slice(-4).map((message) => `
            <div class="list-row conversation-summary-row">
              <strong>${escapeHtml(message.profiles?.full_name || "User")}</strong>
              <span>${escapeHtml(messageSummaryText(message))}</span>
            </div>
          `).join("") || `<p class="helper">No Messages for This Request Yet.</p>`}
          <button class="primary conversation-button" type="button" data-open-request-messages="${request.id}">Open Conversation</button>
        </section>
        ${requestSignatureDocumentsCard(request)}
      </div>
    </section>
  `;
}

function messageEditorToolbar() {
  return `
    <div class="message-editor-toolbar" role="toolbar" aria-label="Message formatting">
      <button type="button" class="message-editor-tool" data-editor-command="bold" title="Bold"><strong>B</strong></button>
      <button type="button" class="message-editor-tool" data-editor-command="italic" title="Italic"><em>I</em></button>
      <button type="button" class="message-editor-tool" data-editor-command="underline" title="Underline"><u>U</u></button>
      <select class="message-editor-style" data-editor-block title="Text style" aria-label="Text style">
        <option value="p">Paragraph</option>
        <option value="h2">Heading</option>
        <option value="h3">Small heading</option>
      </select>
      <button type="button" class="message-editor-tool" data-editor-command="insertUnorderedList" title="Bulleted list">• List</button>
      <button type="button" class="message-editor-tool" data-editor-command="insertOrderedList" title="Numbered list">1. List</button>
      <button type="button" class="message-editor-tool" data-editor-link title="Add link">Link</button>
      <button type="button" class="message-editor-tool" data-editor-command="removeFormat" title="Clear formatting">Clear</button>
    </div>
  `;
}

function messageEditorMarkup({ requestId, textareaId, placeholder }) {
  return `
    <div class="message-editor-shell">
      ${messageEditorToolbar()}
      <div
        class="message-editor"
        contenteditable="true"
        role="textbox"
        aria-multiline="true"
        aria-label="Message"
        data-message-editor="${escapeHtml(requestId)}"
        data-message-text-input="${escapeHtml(textareaId)}"
        data-message-placeholder="${escapeHtml(placeholder)}"
      >${messageHtmlDraftValue(requestId)}</div>
      <textarea id="${escapeHtml(textareaId)}" name="message" data-message-draft="${escapeHtml(requestId)}" tabindex="-1" aria-hidden="true" hidden>${messageDraftValue(requestId)}</textarea>
    </div>
  `;
}

function adminMessagesPage() {
  const request = state.activeRequest || state.requests[0];
  if (!request) return emptyCard("Messages", "Create a request first, then messages will appear here.");
  const requestMessages = state.messages.filter((message) => message.request_id === request.id);

  return `
    <section class="admin-page">
      <div class="admin-heading">
        <div>
          <h1>Message Management</h1>
          <p class="subtitle">${escapeHtml(displayRequestNumber(request))} · ${escapeHtml(request.title)} · ${escapeHtml(clientName(request.client_id))} · ${escapeHtml(lifecycleStageLabel(request))}</p>
        </div>
        <div class="row-actions">
          <button class="secondary small-action" type="button" data-action="refresh-messages">Refresh Messages</button>
          <button class="secondary small-action" type="button" data-action="toggle-message-sound">${state.messageSoundEnabled ? "Mute Sound" : "Enable Sound"}</button>
        </div>
      </div>
      <div class="message-layout">
        <aside class="card message-request-list">
          <p class="section-label">Leads and Work</p>
          ${state.requests.map((item) => `
            <button type="button" class="${item.id === request.id ? "active" : ""}" data-admin-message-request="${item.id}">
              <span>
                <strong>${escapeHtml(clientName(item.client_id))}</strong>
                <span>${escapeHtml(displayRequestNumber(item))}</span>
                <span>${escapeHtml(item.title)} · ${escapeHtml(lifecycleStageLabel(item))}</span>
                <span>${escapeHtml(clientName(item.client_id))}</span>
              </span>
              ${requestUnreadBadge(item.id)}
            </button>
          `).join("")}
        </aside>
        <section>
          ${requestMessages.map(messageCard).join("") || emptyMessage()}
          <form class="card composer" id="internalMessageForm">
            <div class="composer-heading-row">
              <label class="section-label" for="internalMessageText">New Message</label>
              <button class="secondary small-action" type="button" data-action="toggle-message-preview" data-preview-request="${request.id}">${messagePreviewIsOpen(request.id) ? "Hide Preview" : "Preview"}</button>
            </div>
            ${messageEditorMarkup({ requestId: request.id, textareaId: "internalMessageText", placeholder: "Write a message to the client or project team" })}
            ${messagePreviewIsOpen(request.id) ? messagePreviewMarkup(request.id) : ""}
            <div class="selected-file-row" data-selected-file-for="internalAttachmentInput" hidden>
              <span data-selected-file-name></span>
              <button class="remove-file-button" type="button" data-clear-file="internalAttachmentInput" aria-label="Remove selected file">×</button>
            </div>
            <div class="composer-actions">
              <div class="composer-meta">
                <label class="file-control">
                  Attachment
                  <input id="internalAttachmentInput" name="attachment" type="file" />
                </label>
                <span class="helper">Visible on the request conversation.</span>
              </div>
              <button class="primary" type="submit">Send Message</button>
            </div>
          </form>
          <div data-message-end></div>
        </section>
      </div>
    </section>
  `;
}

function adminTeamPage() {
  const editingMember = state.team.find((member) => member.id === state.editingTeamId);
  const formTitle = editingMember ? "Update Team Member" : "Add Team Member";
  const submitText = editingMember ? "Update Team Member" : "Add Team Member";
  const roleValue = teamDraftValue("role", editingMember?.role || "");
  const responsibilities = teamDraftResponsibilities(editingMember);
  const showTeamForm = Boolean(state.teamFormOpen || editingMember || Object.keys(state.teamDraft || {}).length);
  return `
    <section class="admin-page">
      <div class="admin-heading">
        <div>
          <h1>Team Management</h1>
          <p class="subtitle">Internal users who can own, manage, develop, or review work.</p>
        </div>
        ${canManageTeam() ? `<button class="primary" type="button" data-show-team-form>Add Team Member</button>` : ""}
      </div>
      ${canManageTeam() ? `
        ${showTeamForm ? `<section class="card">
          <p class="section-label">${formTitle}</p>
          <form class="admin-form" id="teamForm">
            <label class="field"><span>Full Name</span><input name="fullName" value="${escapeHtml(teamDraftValue("fullName", editingMember?.full_name || ""))}" required /></label>
            <label class="field"><span>Email</span><input name="email" type="email" value="${escapeHtml(teamDraftValue("email", editingMember?.email || ""))}" required /></label>
            <label class="field"><span>Role</span><select name="role">
              <option value="" ${roleValue ? "" : "selected"} disabled>Select Role</option>
              <option value="assignee" ${roleValue === "assignee" ? "selected" : ""}>Assignee</option>
              <option value="developer" ${roleValue === "developer" ? "selected" : ""}>Developer</option>
              <option value="reviewer" ${roleValue === "reviewer" ? "selected" : ""}>Reviewer</option>
              <option value="project_manager" ${roleValue === "project_manager" ? "selected" : ""}>Project Manager</option>
              <option value="owner" ${roleValue === "owner" ? "selected" : ""}>Admin</option>
            </select></label>
            <label class="field"><span>Job Title</span><input name="jobTitle" value="${escapeHtml(teamDraftValue("jobTitle", editingMember?.job_title || ""))}" /></label>
            <fieldset class="field wide team-responsibilities-field">
              <legend>Top Responsibilities (up to 3)</legend>
              ${[0, 1, 2].map((index) => `<input name="responsibilities" value="${escapeHtml(responsibilities[index] || "")}" placeholder="Responsibility ${index + 1}" />`).join("")}
            </fieldset>
            <button class="primary team-form-button" type="submit">${submitText}</button>
            <button class="secondary team-form-button" type="button" data-cancel-team-form>${editingMember ? "Cancel" : "Close"}</button>
          </form>
        </section>` : ""}
      ` : `
        <section class="card">
          <p class="section-label">Team Directory</p>
          <p class="helper">You can view team members. Adding, editing, and deleting team members is restricted to Admin and Project Manager.</p>
        </section>
      `}
      <section class="card">
        <p class="section-label">People</p>
        ${state.team.map((member) => `
          <div class="admin-row">
            <div>
              <strong>${escapeHtml(member.full_name)}</strong>
              <span>${escapeHtml(member.email)} · ${escapeHtml(member.job_title || roleLabel(member.role))}</span>
              <span class="role-meta">${escapeHtml(roleLabel(member.role))}</span>
              ${Array.isArray(member.responsibilities) && member.responsibilities.filter(Boolean).length ? `<ul class="team-responsibility-list">${member.responsibilities.filter(Boolean).slice(0, 3).map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : ""}
            </div>
            <div class="row-actions">
              ${canManageTeam() ? `<button class="secondary small-action" data-edit-team="${member.id}">Edit</button>` : ""}
              ${canDelete() ? `<button class="danger-link" data-delete-team="${member.id}" ${member.id === state.profile.id ? "disabled" : ""}>Delete</button>` : ""}
            </div>
          </div>
        `).join("")}
      </section>
    </section>
  `;
}

function adminSettingsPage() {
  if (!canAccessManagementPages()) {
    return `
      <section class="admin-page settings-page">
        <div class="admin-heading">
          <div>
            <p class="section-label green">Personal Settings</p>
            <h1>Settings</h1>
            <p class="subtitle">Manage your profile details and password.</p>
          </div>
        </div>
        <div class="settings-grid personal-settings-grid">
          <section class="card">
            <p class="section-label">Profile</p>
            <form class="admin-form profile-form" id="profileForm">
              <label class="field"><span>Name</span><input name="fullName" value="${escapeHtml(profileDraftValue("fullName", state.profile.full_name || ""))}" required /></label>
              <label class="field"><span>Email</span><input name="email" type="email" value="${escapeHtml(profileDraftValue("email", state.profile.email || ""))}" required /></label>
              <label class="field"><span>Role</span><input value="${escapeHtml(roleLabel(state.profile.role))}" disabled /></label>
              <button class="primary" type="submit">Update Profile</button>
            </form>
          </section>
        </div>
      </section>
    `;
  }

  return `
    <section class="admin-page">
      <div class="admin-heading">
        <div>
          <p class="section-label green">Workspace Settings</p>
          <h1>Settings</h1>
          <p class="subtitle">Manage the workspace basics and your account password.</p>
        </div>
      </div>
      <div class="settings-grid">
        <section class="card">
          <p class="section-label">Organization Profile</p>
          ${accountRow("Workspace Name", APP_NAME)}
          ${accountRow("Default Admin", state.profile.full_name)}
          ${accountRow("Support Email", "support@accessible.org")}
        </section>
        <section class="card">
          <p class="section-label">Current Workspace</p>
          ${accountRow("Active Clients", new Set(state.requests.filter(isActiveClientRequest).map((request) => request.client_id).filter(Boolean)).size)}
          ${accountRow("Open Leads", state.requests.filter(isLeadRequest).length)}
        </section>
      </div>
    </section>
  `;
}

function messagesPage() {
  if (!state.activeRequest) {
    return emptyCard("No Active Request", "Your portal is ready, but there are no active requests linked to this account yet.");
  }
  const requestFromName = organizationName();
  const requestMessages = state.messages.filter((message) => message.request_id === state.activeRequest.id);

  return `
    <section class="page">
      <div class="heading-accent">
        <h1>Messages</h1>
        <p class="subtitle message-subtitle">${escapeHtml(requestFromName)} · ${escapeHtml(requestTitle())}</p>
        <p class="assigned-line">Team: ${escapeHtml(assignedPeopleText(state.activeRequest.id))}</p>
        <div class="row-actions">
          <button class="secondary small-action" type="button" data-action="refresh-messages">Refresh Messages</button>
          <button class="secondary small-action" type="button" data-action="toggle-message-sound">${state.messageSoundEnabled ? "Mute Sound" : "Enable Sound"}</button>
        </div>
      </div>
      <div class="message-layout client-message-layout">
        ${clientRequestSwitcher()}
        <section>
          <div class="date-row conversation-row"><span>Conversation</span></div>
          ${requestMessages.map(messageCard).join("") || emptyMessage()}
          <form class="card composer" id="messageForm">
            <div class="composer-heading-row">
              <label class="section-label" for="messageText">New Message</label>
              <button class="secondary small-action" type="button" data-action="toggle-message-preview" data-preview-request="${state.activeRequest.id}">${messagePreviewIsOpen(state.activeRequest.id) ? "Hide Preview" : "Preview"}</button>
            </div>
            ${messageEditorMarkup({ requestId: state.activeRequest.id, textareaId: "messageText", placeholder: `Write a message about ${requestTitle()}` })}
            ${messagePreviewIsOpen(state.activeRequest.id) ? messagePreviewMarkup(state.activeRequest.id) : ""}
            <div class="selected-file-row" data-selected-file-for="attachmentInput" hidden>
              <span data-selected-file-name></span>
              <button class="remove-file-button" type="button" data-clear-file="attachmentInput" aria-label="Remove selected file">×</button>
            </div>
            <div class="composer-actions">
              <div class="composer-meta">
                <label class="file-control">
                  Attachment
                  <input id="attachmentInput" name="attachment" type="file" />
                </label>
              </div>
              <button class="primary" type="submit">Send Message</button>
            </div>
          </form>
          <div data-message-end></div>
        </section>
      </div>
    </section>
  `;
}

function messageCard(message) {
  const isClient = message.profiles?.role === "client";
  const messageRequest = state.requests.find((request) => request.id === message.request_id) || state.activeRequest;
  const sender = isClient
    ? (message.profiles?.full_name || clientPrimaryContactName(messageRequest?.client_id))
    : (message.profiles?.full_name || "Team Member");
  const attachment = message.attachment;
  const messageText = displayMessageText(message.message);
  const sanitizedHtml = sanitizeRichTextHtml(stripQuotedReplyHtml(message.message_html || ""));
  // The rich body can contain more content than the plain-text alternative.
  // Base expansion on the body actually displayed, including HTML-only mail.
  const htmlBody = document.createElement("div");
  htmlBody.innerHTML = sanitizedHtml;
  const messageHtml = htmlBody.textContent.trim() ? sanitizedHtml : "";
  const displayedText = messageHtml ? htmlBody.textContent : messageText;
  const isLongMessage = displayedText.length > 420
    || displayedText.split(/\r?\n/).length > 8
    || htmlBody.querySelectorAll("p, div, li, br").length > 8;
  return `
    <article class="message-card ${isClient ? "client" : "team"}">
      <div class="message-head">
        <span class="sender ${isClient ? "client-name" : ""}">${escapeHtml(sender)}</span>
        <time class="time">${formatTime(message.created_at)}</time>
      </div>
      ${messageHtml || (messageText && messageText !== "Attachment") ? `
        <div class="message-text ${isLongMessage ? "is-collapsed" : ""}" data-message-text>${messageHtml || formatMessageText(messageText)}</div>
        ${isLongMessage ? `<button class="message-toggle" type="button" data-action="toggle-message" aria-expanded="false">Show More</button>` : ""}
      ` : ""}
      ${attachment ? attachmentCard(attachment) : ""}
    </article>
  `;
}

function displayMessageText(value) {
  const lines = String(value || "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  const quoteStart = lines.findIndex((line, index) => {
    const normalized = line.replace(/\u00a0/g, " ").trim();
    if (!normalized || index === 0) return false;
    if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(normalized)) return true;
    if (/^>/.test(normalized)) return true;
    if (/^On\b/i.test(normalized)) {
      const attribution = lines.slice(index, index + 4).join(" ").replace(/\u00a0/g, " ");
      if (/\bwrote:\s*$/i.test(attribution.trim())) return true;
    }
    if (/^(From|Sent|Date|Subject):\s+/i.test(normalized) && index > 0) return true;
    return false;
  });
  return (quoteStart >= 0 ? lines.slice(0, quoteStart) : lines)
    .join("\n")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

function messageSummaryText(message) {
  const text = displayMessageText(message?.message)
    .replace(/https?:\/\/\S+/g, "[link]")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 180 ? `${text.slice(0, 177)}...` : text;
}

function formatMessageText(text) {
  const normalized = String(text || "").replace(/\r\n?/g, "\n");
  const linked = normalized.split(/(https?:\/\/[^\s<]+)/gi).map((part, index) => {
    if (index % 2 === 0) return escapeHtml(part);
    const trailingMatch = part.match(/[.,!?;:'")\]}]+$/);
    const punctuation = trailingMatch?.[0] || "";
    const url = punctuation ? part.slice(0, -punctuation.length) : part;
    return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>${escapeHtml(punctuation)}`;
  }).join("");
  return linked
    .replace(/\n/g, "<br />");
}

function attachmentCard(file) {
  const meta = [file.mime_type, formatFileSize(file.file_size)].filter(Boolean).join(" · ");
  return `
    <div class="attachment-card">
      <div class="attachment-file">
        <span class="attachment-icon" aria-hidden="true">📎</span>
        <span>
          <strong>${escapeHtml(file.file_name || "Attachment")}</strong>
          ${meta ? `<small>${escapeHtml(meta)}</small>` : ""}
        </span>
      </div>
      <button class="download-button" type="button" aria-label="Download ${escapeHtml(file.file_name || "attachment")}" data-attachment-id="${escapeHtml(file.id)}">${downloadIcon()}</button>
    </div>
  `;
}

function clientRequestSwitcher() {
  if (isInternal() || !state.requests.length) return "";
  return `
    <aside class="card request-switcher message-request-list client-request-list-card">
          <p class="section-label">Leads and Work</p>
      ${state.requests.map((request) => `
        <button type="button" class="${request.id === state.activeRequest?.id ? "active" : ""}" data-client-message-request="${request.id}">
          <span>
            <strong>${escapeHtml(clientName(request.client_id))}</strong>
            <span>${escapeHtml(request.title)}</span>
            <span>${escapeHtml(clientName(request.client_id))}</span>
          </span>
          ${requestUnreadBadge(request.id)}
        </button>
      `).join("")}
    </aside>
    <section class="client-request-select-card">
      <label class="field" for="clientMessageRequestSelect">
        <span>Request</span>
        <select id="clientMessageRequestSelect" data-client-message-request-select>
          ${state.requests.map((request) => `
            <option value="${escapeHtml(request.id)}" ${request.id === state.activeRequest?.id ? "selected" : ""}>
              ${escapeHtml(clientName(request.client_id))} · ${escapeHtml(request.title)}
            </option>
          `).join("")}
        </select>
      </label>
      <p class="helper">Change request here to view another conversation.</p>
    </section>
  `;
}

function dashboardPage() {
  return `
    <section class="page">
      <h1>Dashboard</h1>
      <p class="subtitle">Review your requests, status, services, and deliverables.</p>
      ${clientRequestCards(state.requests)}
    </section>
  `;
}

function clientRequestPage() {
  if (!state.activeRequest) {
    return emptyCard("Request", "No request is selected.");
  }

  return `
    <section class="page">
      <button class="secondary back-button" data-page="dashboard">Back to Dashboard</button>
      <div class="heading-accent">
        <h1>${escapeHtml(state.activeRequest.title)}</h1>
        <p class="subtitle">${escapeHtml(state.activeRequest.title)} · ${escapeHtml(lifecycleStageLabel(state.activeRequest))} ${requestUnreadBadge(state.activeRequest.id)}</p>
      </div>
      <section class="card status-card">
        <p class="section-label green">Request Details</p>
        ${accountRow("Stage", lifecycleStageLabel(state.activeRequest))}
        ${accountRow("Tagged Team", assignedPeopleText(state.activeRequest.id))}
        ${accountRow("Due Date", formatDate(state.activeRequest.due_date))}
        ${accountRow("Created", formatDate(state.activeRequest.created_at))}
        <p class="card-note">${escapeHtml(state.activeRequest.description || "No description added.")}</p>
      </section>
      ${requestCcPanel()}
      ${statusTracker(state.activeRequest)}
      <section class="card">
        <p class="section-label">Services in this request</p>
        ${requestServices(state.activeRequest).map((service) => `<div class="list-row">${escapeHtml(service)}</div>`).join("") || `<p class="helper">No Services Listed.</p>`}
      </section>
      <section class="card">
        <p class="section-label">Deliverables</p>
        ${state.deliverables.map(deliverableRow).join("") || `<p class="helper">No Deliverables Have Been Released Yet.</p>`}
      </section>
      ${requestSignatureDocumentsCard(state.activeRequest)}
      <button class="primary" type="button" data-open-active-messages>Open Messages for This Request</button>
    </section>
  `;
}

function deliverableRow(deliverable) {
  const file = deliverable.files;
  return `
    <div class="deliverable-row">
      <span>${escapeHtml(deliverable.title)}${file?.file_name ? `<small>${escapeHtml(file.file_name)}</small>` : ""}</span>
      <time>${formatDate(deliverable.sent_at || deliverable.created_at)}</time>
      ${file ? `<button class="download-button" aria-label="Download ${escapeHtml(deliverable.title)}" data-file-id="${file.id}">${downloadIcon()}</button>` : ""}
    </div>
  `;
}

function signatureStatusLabel(status) {
  return String(status || "sent")
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function documentsForRequest(requestId) {
  return state.signatureDocuments.filter((document) => document.request_id === requestId);
}

function signatureRecipientRows(document) {
  const recipients = document.recipients || [];
  return recipients.map((recipient) => `
    <div class="deliverable-row">
      <span>
        ${escapeHtml(recipient.name || recipient.email)}
        <small>${escapeHtml(recipient.email)} · ${escapeHtml(signatureStatusLabel(recipient.status))}</small>
        ${isInternal() && recipient.signing_url ? `<small><a href="${escapeHtml(recipient.signing_url)}" target="_blank" rel="noopener noreferrer">Open signing link</a></small>` : ""}
      </span>
      <span class="status-pill">${escapeHtml(signatureStatusLabel(recipient.status))}</span>
    </div>
  `).join("") || `<p class="helper">No recipients added.</p>`;
}

function signatureEventRows(document) {
  const events = document.events || [];
  return events.map((event) => `
    <div class="signature-event-row">
      <span>
        <strong>${escapeHtml(signatureStatusLabel(event.event_type))}</strong>
        <small>${escapeHtml(signatureEventNote(event.event_note))}</small>
      </span>
      <time>${formatTime(event.created_at)}</time>
    </div>
  `).join("") || `<p class="helper">No activity yet.</p>`;
}

function signatureEventNote(note) {
  const raw = String(note || "");
  try {
    const parsed = JSON.parse(raw);
    return parsed?.message || raw;
  } catch {
    return raw;
  }
}

function signedSignatureDetails(payload) {
  const signedEvent = [...(payload?.events || [])].reverse().find((event) => event.event_type === "signed");
  if (!signedEvent?.event_note) return null;
  try {
    const parsed = JSON.parse(signedEvent.event_note);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function proposalApprovalLabel(document) {
  const events = Array.isArray(document?.events) ? document.events : [];
  const latestEvent = [...events].reverse().find((event) => event?.event_type);
  if (document?.status === "completed" || latestEvent?.event_type === "signed") return "Agreement Signed";
  return "Sent";
}

function proposalViewerModal() {
  const viewer = state.proposalViewer;
  if (!viewer) return "";
  const isDraft = viewer === "draft" || viewer?.type === "draft";
  const documentId = isDraft ? "" : (viewer?.documentId || viewer);
  const proposalDocument = isDraft
    ? null
    : state.signatureDocuments.find((document) => document.id === documentId);
  if (!isDraft && !proposalDocument) return "";

  const details = isDraft
    ? state.signatureDraft || {}
    : parseAgreementDetailsFromSnapshot(proposalDocument.agreement || {}, { document: proposalDocument });
  const detailKind = signatureDocumentKind(details);
  const standaloneMnda = ["mnda", "uploaded-mnda"].includes(detailKind);
  const uploadedDocument = ["uploaded", "uploaded-mnda"].includes(detailKind);
  const uploadedDocumentLabel = signatureDocumentKind(details) === "uploaded-mnda" ? "MNDA" : "proposal";
  const title = isDraft
    ? (standaloneMnda ? "MNDA preview" : "Proposal preview")
    : (proposalDocument.title || (uploadedDocument ? `Uploaded Accessibility Services ${uploadedDocumentLabel}` : "Accessibility Services Proposal"));
  const proposalUrl = proposalDocument
    ? (proposalDocument.recipients || []).find((recipient) => recipient.signing_url)?.signing_url || ""
    : "";
  const proposalIsSigned = Boolean(
    proposalDocument?.status === "completed"
    || (proposalDocument?.events || []).some((event) => event.event_type === "signed" || event.event_type === "completed")
  );
  const uploadedFileUrl = isDraft
    ? details.uploadedFileUrl || ""
    : proposalDocument?.document_url || "";

  return `
    <div class="proposal-viewer-backdrop" data-proposal-viewer-backdrop>
      <section class="proposal-viewer-modal" role="dialog" aria-modal="true" aria-labelledby="proposal-viewer-title">
        <header class="proposal-viewer-header">
          <div>
            <p class="section-label">${isDraft ? signatureDocumentKindLabel(details) : proposalDocument?.proposal_approved ? "Agreement" : signatureDocumentKindLabel(details)}</p>
            <h2 id="proposal-viewer-title">${escapeHtml(title)}</h2>
            ${proposalDocument ? `<p class="helper">${escapeHtml(proposalApprovalLabel(proposalDocument))}</p>` : ""}
          </div>
          <div class="proposal-viewer-actions">
            ${proposalDocument && !proposalIsSigned ? `<button class="secondary signature-document-link" type="button" data-edit-proposal="${escapeHtml(proposalDocument.id)}">Edit and resend</button>` : ""}
            ${proposalUrl ? `<a class="secondary signature-document-link" href="${escapeHtml(proposalUrl)}" target="_blank" rel="noopener noreferrer">${proposalIsSigned ? "Open signed agreement" : "Open client view"}</a>` : ""}
            ${uploadedDocument && uploadedFileUrl
              ? `<a class="secondary signature-document-link" href="${escapeHtml(uploadedFileUrl)}" download="${escapeHtml(details.uploadedFileName || title)}" target="_blank" rel="noopener noreferrer">Download Word file</a>`
              : `<button class="secondary signature-document-link" type="button" data-print-agreement="${isDraft ? "draft" : escapeHtml(documentId)}">Print / Download PDF</button>`}
            <button class="proposal-viewer-close" type="button" aria-label="Close proposal preview" data-close-proposal-view>×</button>
          </div>
        </header>
        <div class="proposal-viewer-document" data-proposal-viewer-document>
          ${uploadedDocument
            ? `<div class="uploaded-proposal-viewer">
                ${uploadedFileUrl ? uploadedWordPreviewMarkup(uploadedFileUrl, title) : `<p class="helper">The Word file is not available for preview yet.</p>`}
                ${uploadedFileUrl ? `<p class="uploaded-proposal-download"><a class="secondary" href="${escapeHtml(uploadedFileUrl)}" download="${escapeHtml(details.uploadedFileName || title)}" target="_blank" rel="noopener noreferrer">Download Word ${uploadedDocumentLabel}</a></p>` : `<p class="helper">The Word file is not available for download yet.</p>`}
              </div>`
            : standaloneMnda
            ? `<section class="proposal-preview-mnda"><h2>Mutual Confidentiality and Non-Disclosure Agreement</h2>${renderMndaTerms(details, { editable: isDraft })}</section>`
            : renderAgreementTerms(details)}
        </div>
      </section>
    </div>
  `;
}

function signatureDocumentCard(document) {
  const request = state.requests.find((item) => item.id === document.request_id);
  const details = parseAgreementDetailsFromSnapshot(document.agreement || {}, { document });
  const documentLabel = signatureDocumentKindLabel(details);
  const proposalUrl = (document.recipients || []).find((recipient) => recipient.signing_url)?.signing_url || "";
  const proposalIsSigned = document.status === "completed"
    || (document.events || []).some((event) => event.event_type === "signed" || event.event_type === "completed");
  return `
    <article class="signature-document-item signature-document-detail-card">
      <div class="signature-document-header">
        <span>
          <strong>${escapeHtml(document.title || "Agreement")}</strong>
          <small>${escapeHtml(request ? `${request.title} · ${lifecycleStageLabel(request)}` : "Request agreement")}</small>
          <small>${documentLabel}</small>
        </span>
        <span class="signature-document-actions">
            <span class="status-pill proposal-status-text">${escapeHtml(proposalApprovalLabel(document))}</span>
            ${proposalIsSigned && proposalUrl ? `<a class="secondary signature-document-link proposal-status-text" href="${escapeHtml(proposalUrl)}" target="_blank" rel="noopener noreferrer">Signed agreement</a>` : ""}
            ${(proposalUrl || document.agreement) ? `<button class="secondary signature-document-link proposal-status-text" type="button" data-open-proposal-view="${escapeHtml(document.id)}">Open</button>` : ""}
        </span>
      </div>
      <div class="signature-document-detail-grid">
        <div>
          <p class="section-label">Recipients</p>
          ${signatureRecipientRows(document)}
        </div>
        <div>
          <p class="section-label">Activity</p>
          <div class="signature-event-list">${signatureEventRows(document)}</div>
        </div>
      </div>
    </article>
  `;
}

function sentProposalFileRow(document) {
  const request = state.requests.find((item) => item.id === document.request_id);
  const sentAt = document.sent_at || document.created_at;
  const signedAt = (document.recipients || []).find((recipient) => recipient.status === "signed")?.signed_at
    || [...(document.events || [])].reverse().find((event) => event.event_type === "signed")?.created_at;
  return `
    <button
      class="sent-proposal-file-row"
      type="button"
      data-open-proposal-view="${document.id}"
    >
      <span class="sent-proposal-file-name">
        <strong>${escapeHtml(document.title || "Accessibility Services Proposal")}</strong>
        ${request ? `<small>${escapeHtml(clientName(request.client_id))} · ${escapeHtml(request.title)}</small>` : ""}
        <small class="sent-proposal-file-date">Sent: ${escapeHtml(formatDate(sentAt))}${signedAt ? ` · Signed: ${escapeHtml(formatDate(signedAt))}` : ""}</small>
      </span>
      <span class="sent-proposal-file-meta">
        <span class="status-pill proposal-status-text">${escapeHtml(proposalApprovalLabel(document))}</span>
        <span class="sent-proposal-file-view proposal-status-text">Open</span>
      </span>
    </button>
  `;
}

function sentProposalsCard(documents, documentKind = "") {
  const filteredDocuments = documentKind
    ? documents.filter((document) => {
      const kind = signatureDocumentKind(parseAgreementDetailsFromSnapshot(document.agreement || {}, { document }));
      if (documentKind === "proposal") return ["proposal", "uploaded"].includes(kind);
      if (documentKind === "mnda") return ["mnda", "uploaded-mnda"].includes(kind);
      return kind === documentKind;
    })
    : documents;
  const sortedDocuments = [...filteredDocuments].sort((left, right) => (
    new Date(right.sent_at || right.created_at || 0).getTime() - new Date(left.sent_at || left.created_at || 0).getTime()
  ));
  return `
    <section class="card sent-proposals-card">
      <div class="section-heading-row">
        <p class="section-label sent-proposals-title">${documentKind === "mnda" ? "MNDA List" : documentKind === "proposal" ? "Proposal List" : documentKind === "uploaded-mnda" ? "Uploaded MNDA List" : documentKind === "uploaded" ? "Uploaded Proposal List" : "Proposal and MNDA List"}</p>
      </div>
      <p class="helper">Select a ${["mnda", "uploaded-mnda"].includes(documentKind) ? "MNDA" : "proposal"} file name to open the full document.</p>
      <div class="sent-proposals-dropdown" role="list">
        ${sortedDocuments.map((document) => sentProposalFileRow(document)).join("") || `<p class="helper">No proposals or MNDAs have been sent yet.</p>`}
      </div>
    </section>
  `;
}

function requestSignatureDocumentsCard(request) {
  const documents = documentsForRequest(request?.id);
  return `
    <section class="card request-documents-card">
      <div class="section-heading-row">
        <p class="section-label">Proposal and MNDA Documents</p>
      </div>
      <div class="request-documents-scroll">
        ${documents.map((document) => `
          <button class="signature-document-row" type="button" data-open-proposal-view="${document.id}">
            <span>
              <strong>${escapeHtml(document.title || "Agreement")}</strong>
              <small>${signatureDocumentKindLabel(parseAgreementDetailsFromSnapshot(document.agreement || {}, { document }))}</small>
            </span>
            <span class="signature-document-row-actions">
              <span class="status-pill proposal-status-text">${escapeHtml(proposalApprovalLabel(document))}</span>
              <span class="signature-document-row-view proposal-status-text">Open</span>
            </span>
          </button>
        `).join("") || `<p class="helper">No proposals or MNDAs have been sent for this request yet.</p>`}
      </div>
    </section>
  `;
}

function signatureRecipientDefaults(request) {
  const client = state.clients.find((item) => item.id === request?.client_id);
  const primary = client?.primary_contact_email
    ? [{ name: client.primary_contact_name || "Primary Contact", email: client.primary_contact_email, role: "signer" }]
    : [];
  const ccContacts = clientContactsForRequest(request?.id)
    .map((contact) => ({ name: contact.name || contact.email, email: contact.email, role: "signer" }));
  return [...primary, ...ccContacts].filter((recipient) => recipient.email).slice(0, 1);
}

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

const DEFAULT_AGREEMENT_TOTAL_COST = "$2,550";

function cleanAgreementText(value) {
  return String(value || "").trim();
}

function defaultAgreementServicesText(wcagStandard = "WCAG 2.2 AA", timeline = "2-week timeline") {
  return `Desktop + Mobile Audit
• ${wcagStandard} standard
• Scope defined below
• ${timeline}
Price: $1,450

Technical Support
• 5 hours
• $150/hour
• Issue Validation
• Technical Questions
Price: $750

VPAT Service
• WCAG Edition — Accessibility Conformance Report
• Issued after validation
Price: $350`;
}

function defaultAgreementScopeText(projectName = "the selected digital asset", wcagStandard = "WCAG 2.2 AA") {
  return `Digital asset / project: ${projectName}
Accessibility standard: ${wcagStandard}
Desktop Environments
Assistive Technology: NVDA screen reader
Browser: Google Chrome
Device: PC Desktop
Operating System: Windows 11
+Mobile Environments
Assistive Technology: VoiceOver screen reader
Browser: Safari
Device: iPhone
Operating System: iOS
Evaluation Methodologies
Screen reader testing
Keyboard-only interaction
Code inspection
Visual inspection
Browser zoom 200% and 400%
Color contrast analyzer tool
Automated accessibility scan (AXE)
Scope excludes documents, third-party portals, subdomains, websites, pages, screens, properties, platforms, or assets not named in this Agreement.`;
}

function defaultAgreementDeliverablesText() {
  return `Audit Report
Administrative Support
Technical Support
Accessibility Conformance Report (VPAT / ACR) when the VPAT service is included.`;
}

function defaultAgreementCostBreakdownText() {
  return `Desktop + Mobile Audit: $1,450
Technical Support: $750
VPAT Service: $350`;
}

function signatureDocumentKind(details = {}) {
  if (details.documentKind === "uploaded-mnda"
    || details.kind === "uploaded_mnda_v1") return "uploaded-mnda";
  if (details.documentKind === "uploaded"
    || details.kind === "uploaded_document_v1") return "uploaded";
  return details.documentKind === "mnda" || details.kind === "accessible_mnda_v1"
    ? "mnda"
    : "proposal";
}

function signatureDocumentKindLabel(details = {}) {
  if (signatureDocumentKind(details) === "uploaded-mnda") return "Uploaded MNDA";
  if (signatureDocumentKind(details) === "uploaded") return "Uploaded Proposal";
  return signatureDocumentKind(details) === "mnda"
    ? "MNDA"
    : "Proposal";
}

function mndaDefaultsForRequest(request) {
  const defaults = agreementDefaultsForRequest(request);
  return {
    kind: "accessible_mnda_v1",
    documentKind: "mnda",
    agreementDate: defaults.agreementDate,
    clientLegalName: defaults.clientLegalName,
    projectName: defaults.projectName,
    includeMnda: false
  };
}

function formatAgreementCurrency(value) {
  const digits = String(value || "").replace(/[^\d]/g, "");
  if (!digits) return "";
  return `$${Number(digits).toLocaleString("en-US")}`;
}

function moneyFromText(value) {
  const text = String(value || "");
  const currencyMatches = [...text.matchAll(/[$£€]\s*([\d,]+(?:\.\d+)?)/g)];
  if (currencyMatches.length) return formatAgreementCurrency(currencyMatches[currencyMatches.length - 1][1]);

  // A plain amount is valid input too, but WCAG versions and durations are not prices.
  const numbers = [...text.matchAll(/\b(\d[\d,]*(?:\.\d+)?)\b/g)]
    .map((match) => ({ value: match[1], index: match.index || 0 }))
    .filter(({ value, index }) => {
      const before = text.slice(Math.max(0, index - 10), index);
      const after = text.slice(index + value.length, index + value.length + 12);
      return !/^2\.[12]$/.test(value) && !/wcag\s*$/i.test(before) && !/^\s*(?:days?|weeks?|months?|hours?|hrs?|horus)\b/i.test(after);
    });
  return numbers.length ? formatAgreementCurrency(numbers[numbers.length - 1].value) : "";
}

function lastMoneyFromText(value) {
  const matches = [...String(value || "").matchAll(/\$?\s*([\d,]+(?:\.\d+)?)/g)];
  return matches.length ? formatAgreementCurrency(matches[matches.length - 1][1]) : "";
}

function parseAgreementNotes(notes, request) {
  const raw = cleanAgreementText(notes);
  if (!raw) return null;

  const defaults = agreementDefaultsForRequest(request);
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const normalized = raw.replace(/\s+/g, " ");
  const urls = [...new Set((raw.match(/https?:\/\/[^\s)]+/g) || []).map((url) => url.replace(/[.,;]+$/, "")))];
  const wcagStandard = normalized.match(/WCAG\s*2\.[12]\s*AA/i)?.[0].replace(/\s+/g, " ").toUpperCase().replace("WCAG 2.", "WCAG 2.") || defaults.wcagStandard;
  const explicitTotalCost = formatAgreementCurrency(normalized.match(/total\s+cost\s*:?\s*\$?\s*([\d,]+)/i)?.[1]);

  const timelineMatch = normalized.match(/(\d+)\s*[- ]?(?:day|business day|week|month)s?/i);
  const expeditedLine = lines.find((line) => /expedited/i.test(line)) || "";
  const expeditedDays = expeditedLine.match(/(\d+)\s*[- ]?(?:day|business day)s?/i)?.[1] || "";
  const timeline = timelineMatch?.[0] || defaults.timeline;
  const vpatLine = lines.find((line) => /vpat/i.test(line)) || "";
  const vpatEdition = vpatLine.match(/\b([A-Za-z]+)\s+Edition\b/i)?.[1];
  const vpatEditionLabel = vpatEdition ? `${vpatEdition.toUpperCase()} Edition` : "WCAG Edition";

  // Treat the assistant message as a lightweight proposal outline. Phase headings
  // are carried onto each service, while service-specific lines remain bullets.
  const serviceTitleFor = (line) => {
    if (/technical\s+support|support\s+horus|support\s+hours/i.test(line)) return "Technical Support";
    if (/user\s+testing/i.test(line)) return "User Testing";
    if (/vpat/i.test(line)) return "VPAT Service";
    if (/expedited/i.test(line)) return "Expedited Service";
    if (/document\s+remediation/i.test(line)) return "Document Remediation";
    if (/certification/i.test(line)) return "Certification";
    if (/audit/i.test(line)) return /mobile/i.test(line) ? "Desktop + Mobile Audit" : "Accessibility Audit";
    return "";
  };
  const defaultServiceBullets = (entry) => {
    if (entry.baseTitle === "Desktop + Mobile Audit" || entry.baseTitle === "Accessibility Audit") {
      return [`${wcagStandard} standard`, "Scope defined below", timeline];
    }
    if (entry.baseTitle === "User Testing") {
      return ["1 session", "30-minute recorded session", "Takes place after remediation and validation", "Session recording and supplemental report provided"];
    }
    if (entry.baseTitle === "Technical Support") {
      return [entry.hours ? `${entry.hours} hours` : "Support hours as requested", "Issue Validation", "Technical Questions"];
    }
    if (entry.baseTitle === "VPAT Service") {
      return [`${entry.editionLabel || vpatEditionLabel} — Accessibility Conformance Report`, "Issued after validation"];
    }
    if (entry.baseTitle === "Expedited Service") return [entry.days ? `${entry.days} days` : "Rush delivery" ];
    return [];
  };
  const entries = [];
  let currentPhase = "";
  let currentEntry = null;
  let inScope = false;
  const scopeLines = [];
  const flushEntry = () => {
    if (!currentEntry) return;
    if (!currentEntry.bullets.length) currentEntry.bullets = defaultServiceBullets(currentEntry);
    entries.push(currentEntry);
    currentEntry = null;
  };

  lines.forEach((rawLine) => {
    const line = rawLine.replace(/^(?:[-•*]|\d+[.)])\s*/, "").trim();
    const phaseMatch = line.match(/^phase\s*(\d+)\s*:?(?:\s*.*)?$/i);
    if (phaseMatch) {
      flushEntry();
      currentPhase = phaseMatch[1];
      inScope = false;
      return;
    }
    if (/^(?:project\s+)?scope\s*[:\-]?\s*$/i.test(line)) {
      flushEntry();
      inScope = true;
      return;
    }
    if (/^(?:cost\s+breakdown|total\s+cost)\s*:?/i.test(line)) {
      inScope = false;
      return;
    }
    if (inScope) {
      scopeLines.push(line);
      return;
    }

    const baseTitle = serviceTitleFor(line);
    const hasServicePrice = Boolean(moneyFromText(line));
    const beginsAsService = /^(?:desktop|accessibility|wcag|technical|support|user|vpat|expedited|document|certification)/i.test(line);
    if (baseTitle && (hasServicePrice || beginsAsService)) {
      flushEntry();
      const hours = line.match(/(\d+)\s*(?:hours?|hrs?|horus)/i)?.[1] || "";
      const days = line.match(/(\d+)\s*[- ]?(?:day|business day)s?/i)?.[1] || "";
      const edition = line.match(/\b([A-Za-z]+)\s+Edition\b/i)?.[1];
      currentEntry = {
        baseTitle,
        title: `${baseTitle}${currentPhase ? ` (Phase ${currentPhase})` : ""}`,
        price: moneyFromText(line),
        hours,
        days,
        editionLabel: edition ? `${edition.toUpperCase()} Edition` : "",
        bullets: []
      };
      return;
    }

    if (!currentEntry) return;
    if (/^price\s*:/i.test(line)) {
      currentEntry.price = moneyFromText(line) || currentEntry.price;
      return;
    }
    if (/^total\s+cost\s*:/i.test(line)) return;
    if (line) currentEntry.bullets.push(line);
  });
  flushEntry();

  const parsedServiceTotal = entries.reduce((sum, entry) => {
    const amount = Number(String(entry.price || "").replace(/[^\d.]/g, ""));
    return Number.isFinite(amount) ? sum + amount : sum;
  }, 0);
  const totalCost = explicitTotalCost || (parsedServiceTotal > 0 ? formatAgreementCurrency(parsedServiceTotal) : "");

  const services = [];
  const costBreakdown = [];
  entries.forEach((entry, index) => {
    if (index) services.push("");
    services.push(entry.title);
    entry.bullets.forEach((bullet) => services.push(`• ${bullet}`));
    if (entry.price) services.push(`Price: ${entry.price}`);
    if (entry.price) costBreakdown.push(`${entry.title}: ${entry.price}`);
  });

  return {
    wcagStandard,
    timeline,
    totalCost,
    servicesText: services.join("\n"),
    scopeText: scopeLines.length ? scopeLines.join("\n") : urls.join("\n"),
    deliverablesText: [
      "Audit Report",
      ...(entries.some((entry) => entry.baseTitle === "VPAT Service") ? [`Accessibility Conformance Report (${vpatEditionLabel})`] : []),
      ...(entries.some((entry) => entry.baseTitle === "Expedited Service") ? ["Expedited service delivery"] : [])
    ].join("\n"),
    costBreakdownText: costBreakdown.join("\n")
  };
}

function agreementDefaultsForRequest(request) {
  const client = state.clients.find((item) => item.id === request?.client_id);
  const clientDisplayName = client?.name || clientName(request?.client_id) || "Client";
  const serviceName = request?.service_type || request?.title || "Accessibility Services";
  const projectName = request?.title || request?.description || "the selected digital asset";
  const wcagStandard = "WCAG 2.2 AA";
  const timeline = "2-week timeline";
  return {
    agreementDate: todayIsoDate(),
    clientLegalName: clientDisplayName,
    projectName,
    wcagStandard,
    timeline,
    totalCost: DEFAULT_AGREEMENT_TOTAL_COST,
    projectOverview: `Accessible.org will provide ${serviceName} for ${clientDisplayName} for ${projectName}. Project completion is governed by the Project Completion section below.`,
    servicesText: defaultAgreementServicesText(wcagStandard, timeline),
    // Scope must come from the request/proposal outline. Never invent a
    // desktop/mobile scope when the requester did not provide one.
    scopeText: "",
    deliverablesText: defaultAgreementDeliverablesText(),
    costBreakdownText: defaultAgreementCostBreakdownText(),
    trackerRequirement: "required-if-validation",
    validationIncluded: "yes",
    technicalSupportIncluded: "no",
    vpatIncluded: "no"
  };
}

function agreementDraftValue(name, request) {
  const defaults = agreementDefaultsForRequest(request);
  const value = state.signatureDraft?.[name];
  return value !== undefined && value !== null && String(value) !== "" ? value : defaults[name] || "";
}

function agreementDetailsFromFormData(formData, request) {
  const defaults = agreementDefaultsForRequest(request);
  const textValue = (name) => String(formData.get(name) || defaults[name] || "").trim();
  const requestedKind = String(formData.get("documentKind") || state.signatureDocumentKind || "proposal").trim();
  const documentKind = requestedKind === "mnda"
    ? "mnda"
    : ["uploaded", "uploaded-mnda"].includes(requestedKind)
      ? requestedKind
      : "proposal";
  if (["uploaded", "uploaded-mnda"].includes(documentKind)) {
    return {
      kind: documentKind === "uploaded-mnda" ? "uploaded_mnda_v1" : "uploaded_document_v1",
      documentKind,
      title: String(formData.get("title") || "").trim(),
      includeMnda: false
    };
  }
  return {
    kind: documentKind === "mnda"
      ? "accessible_mnda_v1"
      : documentKind === "uploaded-mnda"
        ? "uploaded_mnda_v1"
        : documentKind === "uploaded"
          ? "uploaded_document_v1"
        : "accessible_terms_v1",
    documentKind,
    agreementDate: textValue("agreementDate"),
    clientLegalName: textValue("clientLegalName"),
    projectName: textValue("projectName"),
    wcagStandard: textValue("wcagStandard"),
    timeline: textValue("timeline"),
    totalCost: textValue("totalCost"),
    agreementIntro: textValue("agreementIntro"),
    projectOverview: textValue("projectOverview"),
    servicesText: textValue("servicesText"),
    scopeText: textValue("scopeText"),
    deliverablesText: textValue("deliverablesText"),
    costBreakdownText: textValue("costBreakdownText"),
    trackerRequirement: textValue("trackerRequirement"),
    validationIncluded: textValue("validationIncluded"),
    technicalSupportIncluded: textValue("technicalSupportIncluded"),
    vpatIncluded: textValue("vpatIncluded"),
    includeMnda: false
  };
}

function signatureDraftFromForm(form) {
  const formData = new FormData(form);
  const names = formData.getAll("recipientName").map(String);
  const emails = formData.getAll("recipientEmail").map(String);
  const requestId = String(formData.get("requestId") || "");
  const request = state.requests.find((item) => item.id === requestId);
  const requestedKind = String(formData.get("documentKind") || state.signatureDocumentKind || "proposal");
  const documentKind = requestedKind === "mnda"
    ? "mnda"
    : ["uploaded", "uploaded-mnda"].includes(requestedKind)
      ? requestedKind
      : "proposal";
  state.signatureDocumentKind = documentKind;
  const agreementDetails = agreementDetailsFromFormData(formData, request);
  const hasComposer = formData.has("proposalPrompt");
  const composerValue = hasComposer ? String(formData.get("proposalPrompt") || "") : "";
  const promptValue = composerValue.trim() || String(formData.get("agreementPrompt") || "").trim();

  state.signatureDraft = {
    clientId: String(formData.get("clientId") || ""),
    requestId,
    title: String(formData.get("title") || (
      documentKind === "mnda"
        ? "Mutual Confidentiality and Non-Disclosure Agreement"
        : documentKind === "uploaded-mnda"
          ? state.signatureDraft?.uploadedFileName || "Uploaded Mutual Confidentiality and Non-Disclosure Agreement"
          : documentKind === "uploaded"
            ? state.signatureDraft?.uploadedFileName || "Uploaded Accessibility Services Proposal"
          : "Accessibility Services Proposal"
    )),
    documentPurpose: String(formData.get("documentPurpose") || "signature"),
    agreementPrompt: promptValue || state.signatureDraft?.agreementPrompt || "",
    proposalComposerDraft: hasComposer ? composerValue : (state.signatureDraft?.proposalComposerDraft || ""),
    proposalGenerated: Boolean(state.signatureDraft?.proposalGenerated),
    uploadedFile: state.signatureDraft?.uploadedFile || null,
    uploadedFileName: state.signatureDraft?.uploadedFileName || "",
    uploadedFileMimeType: state.signatureDraft?.uploadedFileMimeType || "",
    uploadedFileSize: state.signatureDraft?.uploadedFileSize || 0,
    uploadedFileUrl: state.signatureDraft?.uploadedFileUrl || "",
    uploadedFileRecord: state.signatureDraft?.uploadedFileRecord || null,
    proposalMessages: Array.isArray(state.signatureDraft?.proposalMessages) ? state.signatureDraft.proposalMessages : [],
    ...agreementDetails,
    recipients: names.map((name, index) => ({
      name,
      email: emails[index] || "",
      role: index === 0 ? "signer" : "viewer"
    }))
  };
}

function mergeProposalMessage(currentDraft, parsedDetails, notes, request) {
  if (!currentDraft?.proposalGenerated) return parsedDetails;

  const normalized = cleanAgreementText(notes);
  const next = { ...currentDraft };
  const mentions = (pattern) => pattern.test(normalized);

  if (mentions(/total\s+cost|total\s+price|overall\s+(?:cost|price)/i)) next.totalCost = parsedDetails.totalCost;
  if (mentions(/timeline|turnaround|\b(?:day|days|week|weeks|month|months)\b/i)) next.timeline = parsedDetails.timeline;
  if (mentions(/wcag\s*2\.[12]/i)) next.wcagStandard = parsedDetails.wcagStandard;
  if (mentions(/scope|url|https?:\/\//i)) next.scopeText = parsedDetails.scopeText;
  if (mentions(/deliverable/i)) next.deliverablesText = parsedDetails.deliverablesText;

  // A message that contains service/pricing details is treated as a replacement
  // for the editable services block. A cost-only message changes only Total Cost.
  if (mentions(/audit|technical\s+support|support\s+hours?|vpat|expedited|price\s*:/i)) {
    next.servicesText = parsedDetails.servicesText;
    next.costBreakdownText = parsedDetails.costBreakdownText || next.costBreakdownText;
  }

  if (mentions(/client\s+(?:name|is)|project\s+(?:name|is)|asset\s+(?:name|is)/i)) {
    const clientMatch = normalized.match(/client\s+(?:name|is)\s*[:=-]?\s*([^,.;\n]+)/i);
    const projectMatch = normalized.match(/(?:project|asset)\s+(?:name|is)\s*[:=-]?\s*([^,.;\n]+)/i);
    if (clientMatch?.[1]) next.clientLegalName = clientMatch[1].trim();
    if (projectMatch?.[1]) next.projectName = projectMatch[1].trim();
  }

  return next;
}

function setSignatureDraftRecipientsForRequest(request) {
  const defaults = signatureRecipientDefaults(request);
  state.signatureDraft = {
    ...state.signatureDraft,
    clientId: request?.client_id || state.signatureDraft.clientId || "",
    requestId: request?.id || "",
    recipients: defaults.length ? defaults : [{ name: "", email: "", role: "signer" }]
  };
}

function signatureRecipientInputs(request) {
  const draftRecipients = Array.isArray(state.signatureDraft.recipients) ? state.signatureDraft.recipients : [];
  const defaults = draftRecipients.length ? draftRecipients : signatureRecipientDefaults(request);
  const rows = defaults.length ? defaults : [{ name: "", email: "", role: "signer" }];
  return rows.map((recipient, index) => `
    <div class="signature-recipient-row">
      <label class="field"><span>Recipient Name</span><input name="recipientName" value="${escapeHtml(recipient.name || "")}" /></label>
      <label class="field"><span>Email</span><input name="recipientEmail" type="email" value="${escapeHtml(recipient.email || "")}" /></label>
      ${rows.length > 1 ? `<button class="secondary recipient-remove-button" type="button" data-remove-signature-recipient>Remove Recipient</button>` : ""}
    </div>
  `).join("");
}

function agreementParameterInputs(request) {
  return `
    <p class="section-label">Terms Parameters</p>
    <p class="helper">These fields generate the Terms page. The legal boilerplate stays common; these values are injected into the agreement.</p>
    <section class="agreement-ai-box">
      <label class="field"><span>Paste agreement notes</span><textarea name="agreementPrompt" rows="8" placeholder="$1,450 for a WCAG 2.1 AA desktop + mobile audit&#10;Technical support hours: 5 total cost 750&#10;Expedited service: 3 days 350&#10;VPAT service: 950 INT Edition&#10;total cost: 3600&#10;&#10;scope&#10;https://example.com/page">${escapeHtml(state.signatureDraft?.agreementPrompt || "")}</textarea></label>
      <button class="secondary" type="button" data-generate-agreement-terms>Generate Terms from Notes</button>
      <p class="helper">This fills the editable fields below. You can review and change anything before sending.</p>
    </section>
    <div class="form-grid">
      <label class="field"><span>Agreement Date</span><input name="agreementDate" type="date" value="${escapeHtml(agreementDraftValue("agreementDate", request))}" /></label>
      <label class="field"><span>Client Legal Name</span><input name="clientLegalName" value="${escapeHtml(agreementDraftValue("clientLegalName", request))}" /></label>
      <label class="field"><span>Project / Asset Name</span><input name="projectName" value="${escapeHtml(agreementDraftValue("projectName", request))}" /></label>
      <label class="field"><span>WCAG Standard</span>
        <select name="wcagStandard">
          ${["WCAG 2.1 AA", "WCAG 2.2 AA"].map((option) => `<option value="${option}" ${agreementDraftValue("wcagStandard", request) === option ? "selected" : ""}>${option}</option>`).join("")}
        </select>
      </label>
      <label class="field"><span>Timeline</span><input name="timeline" value="${escapeHtml(agreementDraftValue("timeline", request))}" /></label>
      <label class="field"><span>Total Cost</span><input name="totalCost" placeholder="$2,550" value="${escapeHtml(agreementDraftValue("totalCost", request))}" /></label>
      <label class="field"><span>Tracker Requirement</span>
        <select name="trackerRequirement">
          <option value="required-if-validation" ${agreementDraftValue("trackerRequirement", request) !== "not-required" ? "selected" : ""}>Required only if validation is needed</option>
          <option value="not-required" ${agreementDraftValue("trackerRequirement", request) === "not-required" ? "selected" : ""}>Not required</option>
        </select>
      </label>
      <label class="field"><span>Validation Included</span>
        <select name="validationIncluded">
          <option value="yes" ${agreementDraftValue("validationIncluded", request) !== "no" ? "selected" : ""}>Yes</option>
          <option value="no" ${agreementDraftValue("validationIncluded", request) === "no" ? "selected" : ""}>No</option>
        </select>
      </label>
    </div>
    <label class="field"><span>Services block shown under Project Overview</span><textarea name="servicesText" rows="10">${escapeHtml(agreementDraftValue("servicesText", request))}</textarea></label>
    <label class="field"><span>Project Scope</span><textarea name="scopeText" rows="6">${escapeHtml(agreementDraftValue("scopeText", request))}</textarea></label>
    <label class="field"><span>Deliverables</span><textarea name="deliverablesText" rows="4">${escapeHtml(agreementDraftValue("deliverablesText", request))}</textarea></label>
    <label class="field"><span>Cost Breakdown</span><textarea name="costBreakdownText" rows="4">${escapeHtml(agreementDraftValue("costBreakdownText", request))}</textarea></label>
  `;
}

function proposalHiddenFields(request) {
  const names = [
    "agreementDate",
    "clientLegalName",
    "projectName",
    "wcagStandard",
    "timeline",
    "totalCost",
    "agreementIntro",
    "projectOverview",
    "servicesText",
    "scopeText",
    "deliverablesText",
    "costBreakdownText",
    "trackerRequirement",
    "validationIncluded",
    "technicalSupportIncluded",
    "vpatIncluded"
  ];
  return names.map((name) => `<input type="hidden" name="${name}" value="${escapeHtml(agreementDraftValue(name, request))}" />`).join("");
}

function mndaFormFields(request) {
  return `
    <section class="mnda-edit-fields">
      <p class="section-label">MNDA details</p>
      <p class="helper">The agreement wording and layout are fixed to the approved MNDA template. You can edit the client name; the effective date is generated automatically.</p>
      <div class="form-grid">
        <label class="field"><span>Client Name</span><input name="clientLegalName" value="${escapeHtml(agreementDraftValue("clientLegalName", request))}" required /></label>
        <label class="field"><span>Effective Date</span><input name="agreementDate" type="date" value="${escapeHtml(agreementDraftValue("agreementDate", request))}" readonly /></label>
      </div>
    </section>
  `;
}

function uploadedDocumentFields(documentKind) {
  const label = documentKind === "uploaded-mnda" ? "MNDA" : "proposal";
  return `
    <section class="uploaded-document-fields">
      <p class="section-label">Uploaded ${label}</p>
      <p class="helper">This approved Word ${label} is the final document. Its client name, date, wording, formatting, and file contents will be sent exactly as uploaded. You can edit the portal title and recipients, preview/download the original file, and manage the signing request.</p>
    </section>
  `;
}

function proposalBuilderPreview(request) {
  const draft = state.signatureDraft || {};
  const draftKind = signatureDocumentKind(draft);
  if (["uploaded", "uploaded-mnda"].includes(draftKind)) {
    const uploadedLabel = draftKind === "uploaded-mnda" ? "Uploaded MNDA" : "Uploaded proposal";
    const fileName = draft.uploadedFileName || draft.uploadedFile?.name || "Uploaded proposal";
    return `
      <section class="proposal-builder-preview">
        <div class="proposal-builder-preview-header">
          <div>
            <p class="section-label">${uploadedLabel} preview</p>
            <h2>${escapeHtml(fileName)}</h2>
          </div>
          <div class="proposal-builder-preview-actions">
            <span class="status-pill success">Ready to send</span>
            ${draft.uploadedFileUrl ? `<button class="secondary signature-document-link" type="button" data-open-proposal-view="draft">Preview</button><a class="secondary signature-document-link" href="${escapeHtml(draft.uploadedFileUrl)}" download="${escapeHtml(fileName)}">Download Word file</a>` : ""}
          </div>
        </div>
        <div class="proposal-builder-preview-document uploaded-proposal-preview" data-proposal-preview-document>
          <div class="uploaded-proposal-preview-card">
            <span class="uploaded-proposal-icon" aria-hidden="true">DOCX</span>
            <div>
              <strong>${escapeHtml(fileName)}</strong>
              <p>This original Word document will be sent unchanged. The client will review it and complete the same digital-signature process. Use the link above to preview/download the exact file.</p>
            </div>
          </div>
        </div>
      </section>
    `;
  }
  if (!draft.proposalGenerated) {
    return `
      <section class="proposal-builder-empty">
        <span class="proposal-builder-empty-icon" aria-hidden="true">✦</span>
        <div>
          <strong>Your proposal preview will appear here</strong>
          <p>Paste the scope, services, pricing, and URLs in the conversation. The builder will turn it into the client-facing proposal format.</p>
        </div>
      </section>
    `;
  }

  if (signatureDocumentKind(draft) === "mnda") {
    return `
      <section class="proposal-builder-preview">
        <div class="proposal-builder-preview-header">
          <div>
            <p class="section-label">Generated MNDA</p>
            <h2>Mutual Confidentiality and Non-Disclosure Agreement</h2>
          </div>
          <div class="proposal-builder-preview-actions">
            <span class="status-pill success">Ready to send</span>
            <button class="secondary" type="button" data-open-proposal-view="draft">View MNDA</button>
            <button class="secondary" type="button" data-print-agreement="draft">Print / Download PDF</button>
          </div>
        </div>
        <div class="proposal-builder-preview-document" data-proposal-preview-document>
          <div data-proposal-preview-output>
            ${renderMndaTerms(draft, { editable: true })}
          </div>
        </div>
      </section>
    `;
  }

  return `
    <section class="proposal-builder-preview">
      <div class="proposal-builder-preview-header">
        <div>
          <p class="section-label">Generated proposal</p>
          <h2>Accessibility Services Agreement</h2>
        </div>
        <div class="proposal-builder-preview-actions">
          <span class="status-pill success">Ready to send</span>
          <button class="secondary" type="button" data-open-proposal-view="draft">View proposal</button>
          <button class="secondary" type="button" data-print-agreement="draft">Print / Download PDF</button>
        </div>
      </div>
      <div class="proposal-builder-preview-document" data-proposal-preview-document>
        <div data-proposal-preview-output>
          ${renderAgreementTerms(draft, { editable: true })}
        </div>
      </div>
    </section>
  `;
}

function proposalBuilderChat(request) {
  const draft = state.signatureDraft || {};
  const draftKind = signatureDocumentKind(draft);
  if (["uploaded", "uploaded-mnda"].includes(draftKind)) {
    const uploadedLabel = draftKind === "uploaded-mnda" ? "MNDA" : "proposal";
    const uploadedFile = draft.uploadedFile;
    const fileName = draft.uploadedFileName || uploadedFile?.name || "";
    return `
      <section class="proposal-builder-chat uploaded-proposal-upload">
        <div class="proposal-chat-header">
          <div class="proposal-chat-avatar" aria-hidden="true">▣</div>
          <div>
            <strong>Upload ${uploadedLabel} document</strong>
            <p>Upload the approved Word ${uploadedLabel}. We will send this file through the existing private review and digital-signature process.</p>
          </div>
        </div>
        <label class="field">
          <span>Word ${uploadedLabel} (.doc or .docx)</span>
          <input type="file" name="uploadedProposalFile" accept=".doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" data-uploaded-proposal-file />
        </label>
        ${fileName ? `<p class="uploaded-proposal-file"><strong>${escapeHtml(fileName)}</strong><span>${formatFileSize(draft.uploadedFileSize || uploadedFile?.size || 0)}</span></p>` : `<p class="helper">The client will download the original Word file and sign through the same secure link.</p>`}
      </section>
    `;
  }
  if (signatureDocumentKind(draft) === "mnda") {
    return `
      <section class="proposal-builder-chat proposal-mnda-builder-info">
        <div class="proposal-chat-header">
          <div class="proposal-chat-avatar" aria-hidden="true">✦</div>
          <div>
            <strong>MNDA</strong>
            <p>Review the standard mutual confidentiality and non-disclosure agreement before sending it for signature.</p>
          </div>
        </div>
        <p class="helper">The MNDA is a separate document and signature request. It does not need to be included with a proposal.</p>
      </section>
    `;
  }
  const messages = Array.isArray(draft.proposalMessages) ? draft.proposalMessages : [];
  const composerDraft = draft.proposalComposerDraft || "";
  return `
    <section class="proposal-builder-chat">
      <div class="proposal-chat-header">
        <div class="proposal-chat-avatar" aria-hidden="true">✦</div>
        <div>
          <strong>Proposal assistant</strong>
          <p>Describe the work in plain language. I’ll organize it into the proposal layout.</p>
        </div>
      </div>
      <div class="proposal-chat-messages" aria-live="polite">
        <div class="proposal-chat-message assistant">Tell me the client, scope, services, prices, timeline, and any URLs that should appear in the proposal.</div>
        ${messages.map((message) => `<div class="proposal-chat-message ${message.role === "user" ? "user" : "assistant"}">${formatMessageText(message.text || "")}</div>`).join("")}
      </div>
      <label class="field proposal-chat-input">
        <span>Message the proposal assistant</span>
        <textarea name="proposalPrompt" rows="10" placeholder="Example:\n$1,700 for a WCAG 2.1 AA desktop + mobile audit\nUser Testing: $450\nVPAT Service: $350\nTechnical Support: $450 (3 hours)\nTotal Cost: $2,950\n\nScope:\nhttps://example.com/signin\nhttps://example.com/assistant">${escapeHtml(composerDraft)}</textarea>
      </label>
      <button class="secondary" type="button" data-send-proposal-message>Send message</button>
      <p class="helper">Send details or a correction such as “change the total cost to $900”. The assistant updates the preview after each message.</p>
    </section>
  `;
}

function clientOptionsForDocuments() {
  const clientIds = [...new Set(state.requests.map((request) => request.client_id).filter(Boolean))];
  const clients = state.clients.filter((client) => clientIds.includes(client.id));
  return clients.length
    ? clients
    : clientIds.map((clientId) => ({ id: clientId, name: clientName(clientId) }));
}

function requestsForClient(clientId) {
  return state.requests.filter((request) => request.client_id === clientId);
}

function signatureDocumentsPage({ forcedKind = "" } = {}) {
  if (!isInternal()) {
    return `
      <section class="page">
        <h1>Proposals</h1>
        <p class="subtitle">Proposals are attached to each request. Open a request to view proposal approval and signing status.</p>
        ${clientRequestCards(state.requests)}
      </section>
    `;
  }

  const clients = clientOptionsForDocuments();
  const draft = state.signatureDraft || {};
  const showProposalForm = Boolean(state.proposalFormOpen || hasSignatureDraft());
  const initialClientId = draft.clientId || state.signatureClientSelection || "";
  const clientRequests = requestsForClient(initialClientId);
  const selectedRequest = clientRequests.find((request) => request.id === draft.requestId) || null;
  const documentKind = forcedKind === "mnda" ? "mnda" : signatureDocumentKind(draft);
  const isMndaDocument = ["mnda", "uploaded-mnda"].includes(documentKind);
  const isUploadedDocument = ["uploaded", "uploaded-mnda"].includes(documentKind);
  const pageTitle = isMndaDocument ? "MNDA" : "Proposals";
  const documentTitle = documentKind === "mnda"
    ? "Mutual Confidentiality and Non-Disclosure Agreement"
    : documentKind === "uploaded-mnda"
      ? draft.uploadedFileName || "Uploaded Mutual Confidentiality and Non-Disclosure Agreement"
    : documentKind === "uploaded"
      ? draft.uploadedFileName || "Uploaded Accessibility Services Proposal"
      : "Accessibility Services Proposal";
  const documentDescription = documentKind === "mnda"
    ? "Create a standalone mutual confidentiality and non-disclosure agreement, review it, and send it for signature."
    : documentKind === "uploaded-mnda"
      ? "Upload an approved Word MNDA and send it through the existing review and digital-signature process."
      : documentKind === "uploaded"
        ? "Upload an approved Word proposal and send it through the existing review and digital-signature process."
        : "Build a client-facing proposal from a short conversation, review it, and send it for signature.";
  const uploadButtonKind = isMndaDocument ? "uploaded-mnda" : "uploaded";
  const uploadButtonLabel = isMndaDocument ? "Upload Word MNDA" : "Upload Word Proposal";

  return `
    <section class="${isInternal() ? "admin-page" : "page"}">
      <div class="admin-heading">
        <div>
          <h1>${pageTitle}</h1>
          <p class="subtitle">${documentDescription}</p>
        </div>
        ${isInternal() ? `
          <div class="signature-document-header-actions">
            <button class="primary" type="button" data-show-proposal-form="${isMndaDocument ? "mnda" : "proposal"}">Add ${isMndaDocument ? "MNDA" : "Proposal"}</button>
            <button class="secondary" type="button" data-show-proposal-form="${uploadButtonKind}">${uploadButtonLabel}</button>
          </div>
        ` : ""}
      </div>
      ${isInternal() && showProposalForm ? `
        <form class="proposal-builder" id="signatureDocumentForm">
          <div class="proposal-builder-selection">
          <div class="form-grid">
            <label class="field"><span>Client</span>
              <select name="clientId" data-signature-client-select required>
                <option value="">Select Client</option>
                ${clients.map((client) => `<option value="${client.id}" ${client.id === initialClientId ? "selected" : ""}>${escapeHtml(client.name)}</option>`).join("")}
              </select>
            </label>
            <label class="field"><span>Request</span>
              <select name="requestId" data-signature-request-select required ${initialClientId ? "" : "disabled"}>
                <option value="">Select Request</option>
                ${clientRequests.map((request) => `<option value="${request.id}" ${request.id === selectedRequest?.id ? "selected" : ""}>${escapeHtml(request.title)} · ${escapeHtml(lifecycleStageLabel(request))}</option>`).join("")}
              </select>
            </label>
          </div>
          ${isUploadedDocument
            ? `<label class="field uploaded-document-title-field"><span>Portal title</span><input name="title" value="${escapeHtml(draft.title || documentTitle)}" required /></label>`
            : `<input type="hidden" name="title" value="${escapeHtml(draft.title || documentTitle)}" />`}
          <input type="hidden" name="documentPurpose" value="signature" />
          <input type="hidden" name="documentKind" value="${escapeHtml(documentKind)}" />
          ${isUploadedDocument ? uploadedDocumentFields(documentKind) : isMndaDocument ? mndaFormFields(selectedRequest) : proposalHiddenFields(selectedRequest)}
          </div>
          ${proposalBuilderChat(selectedRequest)}
          ${proposalBuilderPreview(selectedRequest)}
          <section class="proposal-recipient-box">
            <p class="section-label send-to-title">Send to</p>
            <p class="helper">The client contact below will receive a private proposal link.</p>
            <div data-signature-recipient-list>${signatureRecipientInputs(selectedRequest)}</div>
            <button class="secondary add-recipient-button" type="button" data-add-signature-recipient>Add Recipient</button>
          </section>
          <div class="signature-form-actions">
            <button class="primary" type="submit" ${draft.proposalGenerated ? "" : "disabled"}>Send ${isMndaDocument ? "MNDA" : "proposal"}</button>
            <button class="secondary" type="button" data-cancel-proposal-form>Close</button>
          </div>
        </form>
      ` : ""}
      ${sentProposalsCard(state.signatureDocuments, documentKind)}
    </section>
  `;
}

function proposalDocumentsPage() {
  const forcedKind = state.proposalFormOpen
    ? signatureDocumentKind(state.signatureDraft)
    : "proposal";
  return signatureDocumentsPage({ forcedKind });
}

function mndaDocumentsPage() {
  const forcedKind = state.proposalFormOpen
    ? signatureDocumentKind(state.signatureDraft)
    : "mnda";
  return signatureDocumentsPage({ forcedKind });
}

function historyPage() {
  return `
    <section class="page">
      <h1>Work History</h1>
      ${clientRequestCards(state.history)}
    </section>
  `;
}

function clientRequestCards(requests) {
  return requests.map((request) => `
    <section class="card history-card clickable-row" data-client-open-request="${request.id}">
      <h2>${escapeHtml(displayRequestNumber(request))} · ${escapeHtml(request.title)} ${requestUnreadBadge(request.id)}</h2>
      <p>${escapeHtml(request.description || "Request linked to this client account.")}</p>
      <div class="deliverable-row request-card-meta">
          <span>${escapeHtml(request.title || request.service_type || "Accessibility Service")}</span>
        <span class="request-card-status">
          <time>${formatDate(request.due_date || request.closed_at || request.created_at)}</time>
          <span class="status-pill">${escapeHtml(lifecycleStageLabel(request))}</span>
        </span>
      </div>
      <p class="assigned-line">Team: ${escapeHtml(assignedPeopleText(request.id))}</p>
    </section>
  `).join("") || emptyCard("No Work Yet", "Work linked to this client account will appear here.");
}

function accountPage() {
  const client = state.profile?.clients;
  return `
    <section class="page">
      <h1>Account</h1>
      <section class="card">
        <p class="section-label">Organization</p>
        ${accountRow("Organization", client?.name)}
        ${accountRow("Primary Contact", client?.primary_contact_name || state.profile?.full_name)}
        ${accountRow("Email", client?.primary_contact_email || state.profile?.email)}
        ${accountRow("Invoice Email", client?.billing_email)}
        ${accountRow("Client Since", formatDate(client?.created_at))}
        <p class="card-note">To change any of these, send a note in <a href="#" data-jump="messages">Messages</a>.</p>
      </section>
      <section class="card">
        <p class="section-label">Sign In</p>
        <p>You are signed in as ${escapeHtml(state.profile?.email || "")} on this device.</p>
        <button class="primary" id="signOut">Sign Out</button>
      </section>
      ${passwordSection("Password")}
    </section>
  `;
}

function passwordSection(title) {
  const mustChange = Boolean(state.profile?.must_change_password);
  const showForm = mustChange || state.showPasswordForm;
  return `
    <section class="card">
      <p class="section-label">${escapeHtml(title)}</p>
      <p class="helper">
        ${mustChange
          ? "Complete the secure account setup step to continue."
          : `Signed in as ${escapeHtml(state.profile?.email || "")}.`}
      </p>
      ${showForm ? `
        <form class="password-form" id="passwordForm">
          <label class="field">
            <span>New Password</span>
            <input name="password" type="password" autocomplete="new-password" minlength="8" required />
          </label>
          <label class="field">
            <span>Confirm Password</span>
            <input name="confirmPassword" type="password" autocomplete="new-password" minlength="8" required />
          </label>
          <label class="password-toggle">
            <input type="checkbox" data-toggle-password="password,confirmPassword" />
            <span>Show Password</span>
          </label>
          <div class="form-actions">
            <button class="primary" type="submit">Update Password</button>
            ${mustChange ? "" : `<button class="primary" type="button" data-action="cancel-password-change">Cancel</button>`}
          </div>
        </form>
      ` : `
        <button class="primary" type="button" data-action="show-password-change">Update Password</button>
      `}
    </section>
  `;
}

function accountRow(label, value) {
  return `<div class="account-row"><span>${label}</span><strong>${escapeHtml(value || "-")}</strong></div>`;
}

function emptyMessage() {
  return `<article class="message-card team"><p>No Messages Yet. Start the conversation below.</p></article>`;
}

function emptyCard(title, body) {
  return `<section class="card"><h1>${title}</h1><p>${body}</p></section>`;
}

function toastHtml() {
  return `<div class="toast ${state.toast ? "show" : ""}" role="status" aria-live="polite">${escapeHtml(state.toast)}</div>`;
}

function downloadIcon() {
  return `<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M5 20h14v-2H5v2Zm7-16v9.17l3.59-3.58L17 11l-6 6-6-6 1.41-1.41L10 13.17V4h2Z"/></svg>`;
}

function parseAgreementDetailsFromSnapshot(agreement, payload) {
  const text = String(agreement?.agreementText || "").trim();
  if (text) {
    try {
      const parsed = JSON.parse(text);
      if (parsed?.kind === "accessible_terms_v1"
        || parsed?.kind === "accessible_mnda_v1"
        || parsed?.kind === "uploaded_document_v1"
        || parsed?.kind === "uploaded_mnda_v1"
        || parsed?.documentKind === "uploaded"
        || parsed?.documentKind === "uploaded-mnda"
        || parsed?.documentKind === "mnda") return parsed;
    } catch {
      return {
        kind: "legacy_text",
        agreementDate: todayIsoDate(),
        clientLegalName: "Client",
        projectName: agreement?.title || payload?.document?.title || "the selected digital asset",
        projectOverview: text,
        servicesText: defaultAgreementServicesText(),
        scopeText: defaultAgreementScopeText(agreement?.title || payload?.document?.title || "the selected digital asset"),
        deliverablesText: defaultAgreementDeliverablesText(),
        costBreakdownText: defaultAgreementCostBreakdownText(),
        totalCost: DEFAULT_AGREEMENT_TOTAL_COST,
        timeline: "2-week timeline",
        wcagStandard: "WCAG 2.2 AA",
        trackerRequirement: "required-if-validation",
        validationIncluded: "yes"
      };
    }
  }
  return {
    kind: "accessible_terms_v1",
    agreementDate: todayIsoDate(),
    clientLegalName: "Client",
    projectName: agreement?.title || payload?.document?.title || "the selected digital asset",
    projectOverview: "Accessible.org will provide accessibility services for Client for the selected digital asset. Project completion is governed by the Project Completion section below.",
    servicesText: defaultAgreementServicesText(),
    scopeText: defaultAgreementScopeText(agreement?.title || payload?.document?.title || "the selected digital asset"),
    deliverablesText: defaultAgreementDeliverablesText(),
    costBreakdownText: defaultAgreementCostBreakdownText(),
    totalCost: DEFAULT_AGREEMENT_TOTAL_COST,
    timeline: "2-week timeline",
    wcagStandard: "WCAG 2.2 AA",
    trackerRequirement: "required-if-validation",
    validationIncluded: "yes"
  };
}

function renderMndaTerms(details = {}, options = {}) {
  return renderExactMndaTerms(details, options);
}

function renderLegacyMndaTerms(details = {}) {
  const client = cleanAgreementText(details.clientLegalName) || "Client";
  const effectiveDate = details.agreementDate || todayIsoDate();
  const paragraph = (text) => `<p>${escapeHtml(text)}</p>`;
  const list = (items) => agreementBulletList(items);

  return `
    <div class="proposal-terms-content proposal-mnda-content">
      <p class="agreement-intro">This Mutual Confidentiality and Non-Disclosure Agreement (this "Agreement"), effective ${escapeHtml(effectiveDate)} (the "Effective Date"), is entered into by and between Accessible.org, LLC ("Company"), a Texas LLC with its principal place of business at 770 Broadway Street Ste 104 #1126, San Antonio, Texas 78209, and ${escapeHtml(client)} ("Client").</p>

      <h3>Purpose</h3>
      ${paragraph("The parties wish to share Confidential Information (as defined below) in connection with accessibility consulting services to be provided by Company to Client, which may include accessibility audit, VPAT, user testing, and related services (the \"Purpose\").")}

      <h3>Nature of Services and Scope of Access</h3>
      ${paragraph("The services contemplated under this Agreement are evaluative and consultative. Company evaluates digital assets that Client has made, or intends to make, available to an audience, including websites, web applications, mobile applications, software, and documents.")}
      ${paragraph("The assets evaluated are, by their nature and purpose, intended for audience access rather than maintained as confidential.")}
      ${paragraph("Company does not access, and is not engaged to access, Client's internal networks, private databases, source code repositories, employee communications, backend systems, customer data, or other non-public infrastructure.")}
      ${paragraph("The only exception is to the extent Client expressly provides such access in writing and directs Company to perform work involving such access.")}
      ${paragraph("Company does not independently collect, store, process, or transmit personally identifiable information, protected health information, financial account data, or other regulated or sensitive data in connection with the Purpose. To the extent any such data is embedded in materials Client provides or directs Company to evaluate, Company's interaction is limited to what is necessary to perform the services.")}
      ${paragraph("Client acknowledges and agrees that:")}
      ${list([
        "Company's access to Client's Confidential Information is limited to what Client affirmatively provides or to which Client affirmatively grants access.",
        "Client is solely responsible for determining what information, materials, and access to provide to Company in connection with the Purpose.",
        "Company shall not be deemed to have accessed, collected, received, or disclosed any information that Client did not actually provide to Company or to which Client did not actually grant Company access."
      ])}
      ${paragraph("If Client inadvertently provides materials containing Confidential Information that Client did not intend to share, Client shall promptly notify Company in writing, and Company shall take reasonable steps to return or destroy such materials and refrain from further use.")}

      <h3>Confidential Information</h3>
      ${paragraph("\"Confidential Information\" means any non-public information disclosed by either party (the \"Discloser\") to the other party (the \"Recipient\") that is designated as confidential or that, given the nature of the information or the circumstances surrounding its disclosure, reasonably should be considered confidential.")}
      ${paragraph("Confidential Information includes, but is not limited to:")}
      ${list([
        "business plans, methods, and practices;",
        "personnel, customers, and suppliers;",
        "inventions, processes, methods, products, patent applications, and other proprietary rights;",
        "specifications, drawings, sketches, models, samples, tools, computer programs, technical information, or other related information;",
        "financial information and pricing; and",
        "other non-public information relating to the Discloser's business disclosed in connection with the Purpose."
      ])}
      ${paragraph("For purposes of enforcement of this Agreement, information shall be treated as Confidential Information only if the Discloser has identified it in writing as confidential at or before the time of disclosure, or a reasonable person, given the nature and circumstances of the disclosure, would understand it to be confidential.")}
      ${paragraph("The Discloser's internal classification, labeling, or treatment of information as confidential is not binding on the Recipient unless communicated to the Recipient in writing at or before disclosure. Written identification may be made by email, including an email from Client identifying a digital asset as confidential or as not yet released to its intended audience.")}
      ${paragraph("Notwithstanding the foregoing, Confidential Information does not include digital assets, web content, web applications, mobile applications, documents, or other materials that the Discloser has made available to the public or to end users generally, or information contained within such assets.")}
      ${paragraph("Assets that have not yet been released, or that are restricted to internal or limited audiences, remain eligible for treatment as Confidential Information under this Agreement. The technical accessibility or non-accessibility of any asset at the time of evaluation does not render it Confidential Information.")}

      <h3>Exceptions</h3>
      ${paragraph("The obligations under this Agreement shall not apply to any information that:")}
      ${list([
        "was rightfully known to the Recipient prior to receipt from the Discloser;",
        "is or becomes publicly available through no fault of the Recipient;",
        "is rightfully received by the Recipient from a third party without a duty of confidentiality;",
        "is independently developed by the Recipient without the use of Discloser's Confidential Information; or",
        "is required to be disclosed by law, provided that the Recipient gives the Discloser prompt written notice of that requirement prior to disclosure, to the extent legally permitted, and assists in obtaining an order protecting the information from public disclosure."
      ])}

      <h3>Obligations</h3>
      ${paragraph("The Recipient shall:")}
      ${list([
        "hold the Discloser's Confidential Information in confidence and protect it using at least the same degree of care it uses to protect its own confidential information, and in no event less than reasonable care;",
        "use Confidential Information only in connection with the Purpose; and",
        "not disclose Confidential Information to any third party, except to its employees and contractors who have a need to know such information in connection with the Purpose and who are bound by confidentiality obligations at least as protective as those in this Agreement."
      ])}
      ${paragraph("The Recipient remains responsible for compliance with this Agreement by any person to whom it discloses Confidential Information under this section.")}

      <h3>Residual Knowledge</h3>
      ${paragraph("Nothing in this Agreement shall restrict either party's use of general knowledge, skills, and experience retained in the unaided memory of its personnel who have had access to Confidential Information, provided that such use does not involve disclosure of specific Confidential Information.")}

      <h3>Term</h3>
      ${paragraph("This Agreement shall commence on the Effective Date and continue for a period of two (2) years. The confidentiality obligations for Confidential Information disclosed during the term shall terminate upon expiration of this Agreement.")}

      <h3>Return of Materials</h3>
      ${paragraph("Upon the Discloser's written request, the Recipient shall delete the Discloser's Confidential Information in its possession within a reasonable time. The Recipient has no obligation to return any materials and no obligation to delete any materials absent such a request.")}
      ${paragraph("Notwithstanding any request, the Recipient may retain copies to the extent required by applicable law or by bona fide document retention policies applied consistently to the Recipient's records generally. Any retained information remains subject to the confidentiality obligations of this Agreement for the remainder of the term.")}

      <h3>No License</h3>
      ${paragraph("Nothing in this Agreement is intended to grant any rights to either party under any patent, copyright, trade secret, or other intellectual property right, nor shall this Agreement grant any party any rights in or to the other party's Confidential Information except as expressly set forth herein.")}

      <h3>No Warranty</h3>
      ${paragraph("All Confidential Information is provided \"as is\" without warranty of any kind, express or implied. The Discloser shall not be liable for any damages arising from the Recipient's use of Confidential Information provided hereunder.")}

      <h3>Remedies</h3>
      ${paragraph("Each party acknowledges that any breach of this Agreement may cause irreparable harm to the other party for which monetary damages may be inadequate. Accordingly, either party may seek injunctive relief for any threatened or actual breach of this Agreement.")}

      <h3>Non-Solicitation</h3>
      ${paragraph("During the term of this Agreement and for a period of two (2) years thereafter, neither party, nor any of its affiliates, shall, without the prior written consent of the other party, directly or indirectly solicit, recruit, induce, or encourage any employee or contractor of the other party or its affiliates who was involved in activities related to the Purpose to leave their employment or engagement.")}
      ${paragraph("This restriction does not apply to:")}
      ${list([
        "general solicitations that are not specifically targeted at such employees or contractors,",
        "employees or contractors who respond to such general solicitations, or",
        "employees or contractors who independently seek employment or engagement without any solicitation prohibited by this section."
      ])}

      <h3>General Provisions</h3>
      <h4>Governing Law</h4>
      ${paragraph("This Agreement shall be governed by and construed in accordance with the laws of the State of Texas, without regard to its conflicts of law principles. Each party irrevocably submits to the exclusive jurisdiction of the state and federal courts located in Bexar County, Texas.")}
      <h4>Entire Agreement</h4>
      ${paragraph("This Agreement constitutes the entire agreement between the parties with respect to its subject matter and supersedes all previous agreements, whether oral or written, with respect to that subject matter. If the parties enter into a services agreement, this Agreement is incorporated into that services agreement by reference and continues to govern Confidential Information. In the event of a conflict between this Agreement and the services agreement, the services agreement controls.")}
      <h4>Amendment</h4>
      ${paragraph("This Agreement may only be modified by a written amendment signed by authorized representatives of both parties.")}
      <h4>Assignment</h4>
      ${paragraph("Neither party may assign this Agreement without the prior written consent of the other party; provided, however, that either party may assign this Agreement without such consent to an affiliate or to a successor in interest in connection with a merger, reorganization, or sale of all or substantially all of its assets.")}
      <h4>Severability</h4>
      ${paragraph("If any provision of this Agreement is found to be unenforceable, such provision shall be limited or deleted to the minimum extent necessary so that the remaining provisions remain in full force and effect.")}
      <h4>Waiver</h4>
      ${paragraph("The failure of either party to enforce any right or provision of this Agreement shall not constitute a waiver of that right or provision unless acknowledged and agreed to in writing.")}
      <h4>Notices</h4>
      ${paragraph("All notices shall be in writing and delivered by email to the address the receiving party has designated for notices (or, absent a designation, the address it regularly uses to correspond with the sending party). A notice is deemed received on the first business day after it is sent unless the sending party receives a delivery failure message. Each party is responsible for monitoring its designated address.")}

      <h3>Signatures</h3>
      ${paragraph("In witness whereof, the parties have executed this Agreement as of the Effective Date. The signature fields in this Agreement apply only to this standalone MNDA.")}
      <h4>Accessible.org, LLC</h4>
      <div class="provider-signature-block">
        <div class="provider-signature" role="img" aria-label="Signature of Kris Rivenburgh">Kris Rivenburgh</div>
        <div class="provider-signature-line" aria-hidden="true"></div>
        <p><strong>Name:</strong> Kris Rivenburgh<br /><strong>Title:</strong> Founder, Accessible.org<br /><strong>Date:</strong> ${escapeHtml(effectiveDate)}</p>
      </div>
    </div>
  `;
}

function renderExactMndaTerms(details = {}, { editable = false } = {}) {
  const client = cleanAgreementText(details.clientLegalName) || "Client";
  const effectiveDate = details.agreementDate || todayIsoDate();
  const paragraph = (text) => `<p>${escapeHtml(text)}</p>`;
  const list = (items) => agreementBulletList(items);
  const editableClient = proposalInlineText(client, "clientLegalName", editable);
  const editableDate = proposalInlineText(effectiveDate, "agreementDate", editable);

  return `
    <div class="proposal-terms-content proposal-mnda-content">
      <h1 class="mnda-document-title">Mutual Confidentiality and Non-<br />Disclosure Agreement</h1>

      <h2>Parties</h2>
      <p class="agreement-intro">This Mutual Confidentiality and Non-Disclosure Agreement (this "Agreement"), effective <strong>${editableDate}</strong> (the "Effective Date"), is entered into by and between Accessible.org, LLC ("Company"), a Texas LLC with its principal place of business at 770 Broadway Street Ste 104 #1126, San Antonio, Texas 78209, and <strong>${editableClient}</strong> ("Client").</p>

      <h2>Purpose</h2>
      ${paragraph("The parties wish to share Confidential Information (as defined below) in connection with accessibility consulting services to be provided by Company to Client, which may include accessibility audit, VPAT, user testing, and related services (the \"Purpose\").")}

      <h2>Nature of Services and Scope of Access</h2>
      ${paragraph("The services contemplated under this Agreement are evaluative and consultative. Company evaluates digital assets that Client has made, or intends to make, available to an audience, including websites, web applications, mobile applications, software, and documents.")}
      ${paragraph("The assets evaluated are, by their nature and purpose, intended for audience access rather than maintained as confidential.")}
      ${paragraph("Company does not access, and is not engaged to access, Client's internal networks, private databases, source code repositories, employee communications, backend systems, customer data, or other non-public infrastructure.")}
      ${paragraph("The only exception is to the extent Client expressly provides such access in writing and directs Company to perform work involving such access.")}
      ${paragraph("Company does not independently collect, store, process, or transmit personally identifiable information, protected health information, financial account data, or other regulated or sensitive data in connection with the Purpose.")}
      ${paragraph("To the extent any such data is embedded in materials Client provides or directs Company to evaluate, Company's interaction is limited to what is necessary to perform the services.")}
      ${paragraph("Client acknowledges and agrees that:")}
      ${list([
        "Company's access to Client's Confidential Information is limited to what Client affirmatively provides or to which Client affirmatively grants access;",
        "Client is solely responsible for determining what information, materials, and access to provide to Company in connection with the Purpose; and",
        "Company shall not be deemed to have accessed, collected, received, or disclosed any information that Client did not actually provide to Company or to which Client did not actually grant Company access."
      ])}
      ${paragraph("If Client inadvertently provides materials containing Confidential Information that Client did not intend to share, Client shall promptly notify Company in writing, and Company shall take reasonable steps to return or destroy such materials and refrain from further use.")}

      <h2>Confidential Information</h2>
      ${paragraph("\"Confidential Information\" means any non-public information disclosed by either party (the \"Discloser\") to the other party (the \"Recipient\") that is designated as confidential or that, given the nature of the information or the circumstances surrounding its disclosure, reasonably should be considered confidential.")}
      ${paragraph("Confidential Information includes, but is not limited to:")}
      ${list([
        "business plans, methods, and practices;",
        "personnel, customers, and suppliers;",
        "inventions, processes, methods, products, patent applications, and other proprietary rights;",
        "specifications, drawings, sketches, models, samples, tools, computer programs, technical information, or other related information;",
        "financial information and pricing; and",
        "other non-public information relating to the Discloser's business disclosed in connection with the Purpose."
      ])}
      ${paragraph("For purposes of enforcement of this Agreement, information shall be treated as Confidential Information only if:")}
      ${list([
        "the Discloser has identified it in writing as confidential at or before the time of disclosure, or",
        "a reasonable person, given the nature of the information and the circumstances of disclosure, would understand it to be confidential."
      ])}
      ${paragraph("The Discloser's internal classification, labeling, or treatment of information as confidential is not binding on the Recipient unless communicated to the Recipient in writing at or before disclosure. Written identification may be made by email, including an email from Client identifying a digital asset as confidential or as not yet released to its intended audience.")}
      ${paragraph("Notwithstanding the foregoing, Confidential Information does not include digital assets, web content, web applications, mobile applications, documents, or other materials that the Discloser has made available to the public or to end users generally, or information contained within such assets.")}
      ${paragraph("Assets that have not yet been released, or that are restricted to internal or limited audiences, remain eligible for treatment as Confidential Information under this Agreement.")}
      ${paragraph("The technical accessibility or non-accessibility of any asset at the time of evaluation does not render it Confidential Information.")}

      <h2>Exceptions</h2>
      ${paragraph("The obligations under this Agreement shall not apply to any information that:")}
      ${list([
        "was rightfully known to the Recipient prior to receipt from the Discloser;",
        "is or becomes publicly available through no fault of the Recipient;",
        "is rightfully received by the Recipient from a third party without a duty of confidentiality;",
        "is independently developed by the Recipient without the use of Discloser's Confidential Information; or",
        "is required to be disclosed by law, provided that the Recipient gives the Discloser prompt written notice of such requirement prior to disclosure, to the extent legally permitted, and assists in obtaining an order protecting the information from public disclosure."
      ])}

      <h2>Obligations</h2>
      ${paragraph("The Recipient shall:")}
      ${list([
        "hold the Discloser's Confidential Information in confidence and protect it using at least the same degree of care it uses to protect its own confidential information, and in no event less than reasonable care;",
        "use Confidential Information only in connection with the Purpose; and",
        "not disclose Confidential Information to any third party, except to its employees and contractors who have a need to know such information in connection with the Purpose and who are bound by confidentiality obligations at least as protective as those in this Agreement."
      ])}
      ${paragraph("The Recipient remains responsible for compliance with this Agreement by any person to whom it discloses Confidential Information under this section.")}

      <h2>Residual Knowledge</h2>
      ${paragraph("Nothing in this Agreement shall restrict either party's use of general knowledge, skills, and experience retained in the unaided memory of its personnel who have had access to Confidential Information, provided that such use does not involve disclosure of specific Confidential Information.")}

      <h2>Term</h2>
      ${paragraph("This Agreement shall commence on the Effective Date and continue for a period of two (2) years. The confidentiality obligations for Confidential Information disclosed during the term shall terminate upon expiration of this Agreement.")}

      <h2>Return of Materials</h2>
      ${paragraph("Upon the Discloser's written request, the Recipient shall delete the Discloser's Confidential Information in its possession within a reasonable time. The Recipient has no obligation to return any materials and no obligation to delete any materials absent such a request.")}
      ${paragraph("Notwithstanding any request, the Recipient may retain copies to the extent required by applicable law or by bona fide document retention policies applied consistently to the Recipient's records generally. Any retained information remains subject to the confidentiality obligations of this Agreement for the remainder of the term.")}

      <h2>No License</h2>
      ${paragraph("Nothing in this Agreement is intended to grant any rights to either party under any patent, copyright, trade secret, or other intellectual property right, nor shall this Agreement grant any party any rights in or to the other party's Confidential Information except as expressly set forth herein.")}

      <h2>No Warranty</h2>
      ${paragraph("All Confidential Information is provided \"as is\" without warranty of any kind, express or implied. The Discloser shall not be liable for any damages arising from the Recipient's use of Confidential Information provided hereunder.")}

      <h2>Remedies</h2>
      ${paragraph("Each party acknowledges that any breach of this Agreement may cause irreparable harm to the other party for which monetary damages may be inadequate. Accordingly, either party may seek injunctive relief for any threatened or actual breach of this Agreement.")}

      <h2>Non-Solicitation</h2>
      ${paragraph("During the term of this Agreement and for a period of two (2) years thereafter, neither party, nor any of its affiliates, shall, without the prior written consent of the other party, directly or indirectly solicit, recruit, induce, or encourage any employee or contractor of the other party or its affiliates who was involved in activities related to the Purpose to leave their employment or engagement.")}
      ${paragraph("This restriction does not apply to:")}
      ${list([
        "general solicitations that are not specifically targeted at such employees or contractors,",
        "employees or contractors who respond to such general solicitations, or",
        "employees or contractors who independently seek employment or engagement without any solicitation prohibited by this section."
      ])}

      <h2>General Provisions</h2>
      <h3>Governing Law</h3>
      ${paragraph("This Agreement shall be governed by and construed in accordance with the laws of the State of Texas, without regard to its conflicts of law principles. Each party irrevocably submits to the exclusive jurisdiction of the state and federal courts located in Bexar County, Texas.")}
      <h3>Entire Agreement</h3>
      ${paragraph("This Agreement constitutes the entire agreement between the parties with respect to its subject matter and supersedes all previous agreements, whether oral or written, with respect to that subject matter.")}
      ${paragraph("If the parties enter into a services agreement, this Agreement is incorporated into that services agreement by reference and continues to govern Confidential Information. In the event of a conflict between this Agreement and the services agreement, the services agreement controls.")}
      <h3>Amendment</h3>
      ${paragraph("This Agreement may only be modified by a written amendment signed by authorized representatives of both parties.")}
      <h3>Assignment</h3>
      ${paragraph("Neither party may assign this Agreement without the prior written consent of the other party; provided, however, that either party may assign this Agreement without such consent to an affiliate or to a successor in interest in connection with a merger, reorganization, or sale of all or substantially all of its assets.")}
      <h3>Severability</h3>
      ${paragraph("If any provision of this Agreement is found to be unenforceable, such provision shall be limited or deleted to the minimum extent necessary so that the remaining provisions remain in full force and effect.")}
      <h3>Waiver</h3>
      ${paragraph("The failure of either party to enforce any right or provision in this Agreement shall not constitute a waiver of that right or provision unless acknowledged and agreed to in writing.")}
      <h3>Notices</h3>
      ${paragraph("All notices shall be in writing and delivered by email to the address the receiving party has designated for notices (or, absent a designation, the address it regularly uses to correspond with the sending party).")}
      ${paragraph("A notice is deemed received on the first business day after it is sent unless the sending party receives a delivery failure message. Each party is responsible for monitoring its designated address.")}

      <h2>Signatures</h2>
      ${paragraph("In witness whereof, the parties have executed this Agreement as of the Effective Date.")}
      <div class="mnda-signature-party"><strong>Accessible.org, LLC</strong></div>
      <div class="mnda-signature-block">
        <p><span>Signature:</span> <strong class="provider-signature" role="img" aria-label="Signature of Kris Rivenburgh">Kris Rivenburgh</strong></p>
        <p><span>Name:</span> Kris Rivenburgh</p>
        <p><span>Title:</span> Founder, Accessible.org</p>
        <p><span>Date:</span> ${editableDate}</p>
      </div>
      <div class="mnda-signature-party"><strong>Client</strong></div>
      <div class="mnda-signature-block mnda-client-signature-block">
        <p><span>Signature:</span> __________________________</p>
        <p><span>Name:</span> __________________________</p>
        <p><span>Title:</span> __________________________</p>
        <p><span>Date:</span> __________________________</p>
      </div>
    </div>
  `;
}

function multilineParagraph(value) {
  const lines = String(value || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return "";
  return `<p>${lines.map(escapeHtml).join("<br />")}</p>`;
}

function multilineList(value) {
  const lines = String(value || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return "";
  return `<ul>${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>`;
}

function agreementBulletList(items) {
  return `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;
}

function agreementServiceBlockHtml(value) {
  const lines = String(value || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const html = [];
  let bullets = [];
  const flushBullets = () => {
    if (!bullets.length) return;
    html.push(agreementBulletList(bullets));
    bullets = [];
  };

  lines.forEach((line) => {
    const bulletMatch = line.match(/^[•*-]\s*(.+)$/);
    if (bulletMatch) {
      bullets.push(bulletMatch[1]);
      return;
    }
    flushBullets();
    if (/^price\s*:/i.test(line)) {
      html.push(`<p>${escapeHtml(line)}</p>`);
    } else {
      html.push(`<h4 class="agreement-service-title">${escapeHtml(line)}</h4>`);
    }
  });

  flushBullets();
  return html.join("");
}

function proposalInlineText(value, field, editable) {
  const text = escapeHtml(value || "");
  return editable
    ? `<span class="proposal-inline-editable" contenteditable="true" data-proposal-inline-edit="${field}" role="textbox" spellcheck="true">${text}</span>`
    : text;
}

function proposalInlineBlock(html, field, editable) {
  return editable
    ? `<div class="proposal-inline-editable proposal-inline-block" contenteditable="true" data-proposal-inline-edit="${field}" role="textbox" spellcheck="true">${html}</div>`
    : html;
}

function hasOnlyOldPlaceholderText(value, projectName) {
  const text = cleanAgreementText(value).replace(/\s+/g, " ").toLowerCase();
  const project = cleanAgreementText(projectName).replace(/\s+/g, " ").toLowerCase();
  return !text
    || text === "scope to be defined by the agreement administrator."
    || text === "scope to be defined by the agreement administrator"
    || text === "accessibility services scope defined below price:"
    || text === "audit report"
    || (project && text === project && /^agreement\s+\d+$/i.test(cleanAgreementText(projectName)));
}

function isSyntheticScopeText(value) {
  const text = cleanAgreementText(value).replace(/\s+/g, " ");
  return /Digital asset \/ project:/i.test(text)
    && /Desktop Environments/i.test(text)
    && /Evaluation Methodologies/i.test(text)
    && /Scope excludes documents/i.test(text);
}

function renderAgreementTerms(details, { editable = false } = {}) {
  const client = details.clientLegalName || "Client";
  const project = details.projectName || "the selected digital asset";
  const wcagStandard = cleanAgreementText(details.wcagStandard) || "WCAG 2.2 AA";
  const timeline = cleanAgreementText(details.timeline) || "2-week timeline";
  const deliveryTimeline = timeline
    .replace(/\s+timeline\s*$/i, "")
    .replace(/^(\d+)\s*[- ]?week$/i, "$1 weeks")
    .replace(/^(\d+)\s*[- ]?day$/i, "$1 days");
  const totalCost = cleanAgreementText(details.totalCost) || DEFAULT_AGREEMENT_TOTAL_COST;
  const servicesText = hasOnlyOldPlaceholderText(details.servicesText, project)
    ? ""
    : cleanAgreementText(details.servicesText);
  const scopeText = isSyntheticScopeText(details.scopeText) || hasOnlyOldPlaceholderText(details.scopeText, project)
    ? ""
    : cleanAgreementText(details.scopeText);
  const deliverablesText = hasOnlyOldPlaceholderText(details.deliverablesText, project)
    ? ""
    : cleanAgreementText(details.deliverablesText);
  const costBreakdownText = cleanAgreementText(details.costBreakdownText);
  const hasTechnicalSupport = /technical\s+support/i.test(servicesText);
  const hasVpat = /\bvpat\b|accessibility\s+conformance\s+report/i.test(servicesText);
  const hasExpedited = /\bexpedited\b/i.test(servicesText);
  const hasMobileAudit = /desktop\s*\+\s*mobile|mobile\s+(?:audit|environment|testing)/i.test(servicesText);
  const trackerText = details.trackerRequirement === "not-required"
    ? "Accessibility Tracker is not required for this agreement unless the parties later agree otherwise in writing."
    : "The Accessibility Tracker platform is required only if Client would like Service Provider to validate fixes. Tracker is not required for the audit or other services. If validation is needed, Client may sign up month-to-month (plans start at $19/month) or purchase a 1-year plan upfront through this Agreement.";
  const validationText = details.validationIncluded === "no"
    ? "Validation is not included unless later added by written Addendum."
    : "Remediation must begin within 21 days of audit report delivery, no gap in project activity may exceed 14 days, and remediation and validation must be completed within 4 months of audit report delivery. Outside these windows, a new audit is required (see Validation).";
  const agreementIntroText = details.agreementIntro || `This Services Agreement (the “Agreement”) is made on ${details.agreementDate || todayIsoDate()} between Accessible.org, LLC, a Texas company with its principal place of business at 770 Broadway Street Ste 104 #1126, San Antonio, Texas 78209 (“Service Provider”), and ${client} (“Client”).`;
  const projectOverviewText = details.projectOverview || `Accessible.org will provide the following accessibility services for ${client} for ${project}. Project completion is governed by the Project Completion section below.`;
  const selectedServicesMarkup = servicesText
    ? proposalInlineBlock(agreementServiceBlockHtml(servicesText), "servicesText", editable)
    : `<p class="proposal-missing-field">No selected services have been added yet.</p>`;
  const selectedScopeMarkup = scopeText
    ? proposalInlineBlock(multilineList(scopeText), "scopeText", editable)
    : `<p class="proposal-missing-field">No project pages or screens have been added yet.</p>`;
  const selectedDeliverablesMarkup = deliverablesText
    ? proposalInlineBlock(multilineList(deliverablesText), "deliverablesText", editable)
    : `<p class="proposal-missing-field">No deliverables have been selected yet.</p>`;
  const selectedCostBreakdownMarkup = costBreakdownText
    ? proposalInlineBlock(multilineList(costBreakdownText), "costBreakdownText", editable)
    : `<p class="proposal-missing-field">No cost breakdown has been added yet.</p>`;
  const technicalSupportMarkup = hasTechnicalSupport
    ? `<p><strong>Technical Support Hours:</strong> Technical support hours are available for up to 5 hours and are available until the project is complete. If more than 30 minutes of technical support remains, that time will be available as a credit for up to 10 months from the date of payment. Additional technical support hours are available at $140 an hour.</p>`
    : "";
  const expeditedMarkup = hasExpedited
    ? `<h3>Expedited Service</h3>
      <p>Expedited service shortens audit report delivery from the standard 2 weeks after the project start date to the delivery time stated in Project Timeline. The expedite fee is charged per audit and is shown in the cost breakdown.</p>
      <p>Expedited delivery depends on Client providing working access to all content within scope when payment is made. The project start date, and therefore the expedited delivery date, does not begin until Service Provider has working access.</p>`
    : "";
  const vpatMarkup = hasVpat
    ? `<h3>VPAT Service</h3>
      <p>A Voluntary Product Accessibility Template (VPAT) is used to generate an Accessibility Conformance Report (ACR). The ACR documents the conformance level of a product against the specified accessibility standard.</p>
      <h4>Certification Details</h4>
      <p>Service Provider certification and conformance statements are contingent upon full WCAG conformance, without exception. Certification is only possible upon either 1) an audit returning 0 accessibility issues or 2) validation of fixes.</p>
      <h4>Documentation</h4>
      <p>When all issues within the defined scope have been properly fixed and validated, Service Provider can issue certification and conformance documentation. Certification is only issued when there is full conformance with the technical standard for the entire defined scope.</p>
      <h4>VPAT / Accessibility Conformance Report (ACR)</h4>
      <p>The ACR documents the conformance level of a product against the specified accessibility standard.</p>
      <h4>Accessible.org Certification</h4>
      <p>Accessible.org Certification confirms full conformance with the specified WCAG standard and includes the scope of certification, date of issuance, evaluation methodologies, and Service Provider’s qualifications as accessibility experts.</p>
      <h4>Statement of Conformance</h4>
      <p>A Statement of Conformance follows the W3C’s conformance requirements and states that the listed assets, pages, and screens are fully WCAG conformant.</p>
      <h4>Statement of Partial Conformance</h4>
      <p>If parts of Client’s digital asset are not under Client’s control and are non-conformant, a Statement of Partial Conformance can be issued stating that all controllable elements are WCAG conformant.</p>`
    : "";
  const auditEnvironmentsMarkup = hasMobileAudit
    ? `<h4>Desktop Environments</h4>
      ${agreementBulletList(["Assistive Technology: NVDA screen reader", "Browser: Google Chrome", "Device: PC Desktop", "Operating System: Windows 11"])}
      <h4>Mobile Environments</h4>
      ${agreementBulletList(["Assistive Technology: VoiceOver screen reader", "Browser: Safari", "Device: iPhone", "Operating System: iOS"])}
      <h4>Evaluation Methodologies</h4>`
    : `<h4>Desktop Environments</h4>
      ${agreementBulletList(["Assistive Technology: NVDA screen reader", "Browser: Google Chrome", "Device: PC Desktop", "Operating System: Windows 11"])}
      <h4>Evaluation Methodologies</h4>`;

  return `
    <div class="proposal-terms-content">
      <h1 class="agreement-document-title">Accessibility Services Agreement</h1>
      <p class="agreement-intro ${editable ? "proposal-inline-editable" : ""}" ${editable ? 'contenteditable="true" data-proposal-inline-edit="agreementIntro" role="textbox" spellcheck="true"' : ""}>${escapeHtml(agreementIntroText)}</p>

      <h3>Project Overview</h3>
      ${proposalInlineBlock(multilineParagraph(projectOverviewText), "projectOverview", editable)}
      ${selectedServicesMarkup}

      <h3>Key Terms</h3>
      <p>Below are key provisions of this Agreement. The full terms govern.</p>
      <p><strong>Total Cost:</strong> ${proposalInlineText(totalCost, "totalCost", editable)}. Payment terms are set forth in the Payment Terms section.</p>
      <p><strong>Electronic Payment Only:</strong> All payments must be made electronically. Physical checks and third-party payment platforms (e.g., Bill.com, Rippling, etc.) are not accepted. Wire transfer or ACH is preferred for agreements with a Total Cost over $10,000.</p>
      <p><strong>Accessibility Tracker:</strong> ${escapeHtml(trackerText)}</p>
      <p><strong>Scope:</strong> The scope named in this Agreement is final upon execution. Post-execution changes are addressed through Addendum and may involve additional fees.</p>
      ${technicalSupportMarkup}
      <p><strong>Validation Windows:</strong> ${escapeHtml(validationText)}</p>

      <h3>Project Timeline</h3>
      <p>Project start date is one day after payment is received by Service Provider. If access to content within scope is required and has not been provided when payment is received, the project start date is one day after Service Provider receives working access.</p>
      <p>Service Provider will deliver audit report via email within ${proposalInlineText(deliveryTimeline, "timeline", editable)} after the project start date.</p>

      <h3>Communication and Project Management</h3>
      <h4>Platforms and Tools</h4>
      <p>Service Provider utilizes the following platforms for project delivery, tracking, and communication:</p>
      ${agreementBulletList([
        "Technical Support: Accessibility Tracker platform for validation and related technical questions; email and video calls for all other technical support.",
        "Virtual Meetings: Video calls for all scheduled consultation and support.",
        "Communication: Email for all non-technical project-related correspondence."
      ])}
      <h4>Accessibility Tracker</h4>
      <p>Accessibility Tracker is our accessibility project platform that enables clients to easily track and manage their project. Tracker saves time and lowers project cost by making remediation more efficient and reducing technical support hours needed for questions and validation.</p>
      <p>Tracker is required only for clients who would like us to validate fixes. Clients who do not need validation do not need Tracker. Most single digital asset projects (e.g., a single website accessibility audit) can be completed using a Small Business Plan ($19/month, cancel anytime).</p>
      <p>1-Year Plan Option: Rather than signing up month-to-month, Client may purchase a 1-year Accessibility Tracker plan upfront through this Agreement:</p>
      ${agreementBulletList(["$250 for 1 project", "$500 for 4 projects", "$1,100 for 10 projects"])}
      <p>Service Provider will set up Client’s account and configure projects. The plan term is 12 months from account activation, ends automatically, and does not auto-renew unless Client requests renewal. If selected, the plan amount is added to the Total Cost under Project Cost.</p>
      <p>Learn more about pricing and plan options at AccessibilityTracker.com/pricing.</p>
      <h4>Communication Guidelines</h4>
      <p>To ensure efficient project management across multiple clients, routine status questions and check-ins prior to established deadlines are not included in the scope of services.</p>
      <h4>Alternative Platforms</h4>
      <p>The use of additional project management or communication platforms such as Basecamp, Slack, or custom project email addresses is not included in the standard service agreement. Implementation of custom communication and platforms requires prior negotiation and may incur additional fees.</p>

      <h3>Audit Process</h3>
      <p>We conduct thorough, formal accessibility evaluations using a robust combination of environments and methodologies. Choosing the desktop + mobile option means your audit will include additional mobile environments as marked below.</p>
      <p>Additional environments can be added for a fee upon request.</p>
      <p>Audit work is measured against ${escapeHtml(wcagStandard)} unless another standard is expressly stated in this Agreement.</p>
      ${auditEnvironmentsMarkup}
      ${agreementBulletList(["Screen reader testing", "Keyboard-only interaction", "Code inspection", "Visual inspection", "Browser zoom 200% and 400%", "Color contrast analyzer tool", "Automated accessibility scan (AXE)"])}
      <h4>Audit Report</h4>
      <p>Upon audit completion, you will receive a detailed Excel spreadsheet report that includes the following information:</p>
      ${agreementBulletList(["Issue description", "URL location", "Specific element location", "Testing environment", "Applicable WCAG success criterion", "Related code", "Visual documentation (screenshots/clips)", "Remediation recommendations", "Additional notes"])}
      <h4>Audit Support</h4>
      <p>All audit packages include administrative support to ensure Client is able to understand and use the audit report.</p>
      <h4>Technical Support</h4>
      <p>Technical support is provided by an accessibility expert who will answer questions related to the audit, remediation, and digital accessibility. Support includes:</p>
      ${agreementBulletList(["Email communication", "Video calls", "Direct access to accessibility experts"])}

      <h3>Validation</h3>
      <p>Validation is available for issues identified in Service Provider’s audit report. Validation is performed using technical support hours and tracked in Accessibility Tracker. So that audit findings remain current, the following windows apply:</p>
      ${agreementBulletList([
        "Remediation must begin within 21 days of audit report delivery, with status logged in Accessibility Tracker.",
        "No gap in project activity may exceed 14 days.",
        "Remediation and validation must be completed within 4 months of audit report delivery."
      ])}
      <p>If any window is not met, a new audit is required before Service Provider validates fixes or issues any documentation, including Accessibility Conformance Reports, certifications, conformance statements, or validation reports.</p>
      <h4>Validation Turnaround</h4>
      <p>Service Provider will complete the initial validation round within five (5) business days of Client’s submission for validation, and each subsequent validation round within three (3) business days of resubmission.</p>
      <h4>Validation Hours</h4>
      <p>Validation activity draws against the technical support hours included in this Agreement. Service Provider will provide advance written notice before the included technical support hours are used up. Continued validation beyond the included hours requires the purchase of additional technical support hours, payable in advance.</p>
      <h4>Pre-Remediation Static State</h4>
      <p>From the project start date until remediation is initiated, no changes whatsoever may be made to the digital asset. This includes content updates, code changes, design adjustments, third-party integration changes, and platform or framework modifications. Any change during this period invalidates the audit and triggers the Re-Audit Requirements below.</p>
      <p>If a change is unavoidable, Client must notify Service Provider in writing at least 5 days in advance. Service Provider will determine in its sole judgment whether the audit can proceed as planned, must be re-scoped, or must be re-audited at Client’s cost.</p>
      <h4>Permitted Changes During Validation</h4>
      <p>The only changes permitted to the audited asset during validation are remediation actions directly responsive to issues identified in the audit report. Any non-responsive change during validation invalidates the audit and triggers the Re-Audit Requirements below.</p>
      <h4>Re-Audit Requirements</h4>
      <p>Where a new audit is required under this Agreement, including when a validation window is not met, when the audit has been invalidated, or where Client otherwise requires Service Provider to re-evaluate previously audited content, the following terms apply:</p>
      ${agreementBulletList([
        "Within four (4) months of original audit report delivery, and provided no significant changes have been made to the audited asset, a re-audit covering the same scope may be conducted at seventy percent (70%) of the original agreement total.",
        "After four (4) months from original audit report delivery, or where Service Provider determines in its reasonable judgment that significant changes have been made to the audited asset, a re-audit will be priced as a new engagement at then-current rates.",
        "“Significant changes” includes, but is not limited to, modifications to navigation structure, page templates, design systems, frameworks, platforms, or any changes substantially altering the layout, functionality, or content of the audited asset. Minor content updates and remediation directly responsive to the original audit findings do not constitute significant changes."
      ])}
      <h4>Completion Window Extension</h4>
      <p>Client may purchase up to two extension months: $100 per month if purchased at signing, or $250 per month if purchased after the project is underway. Extension months extend only the four-month completion window; the 21-day initiation window and the 14-day activity requirement are unaffected.</p>
      <h4>Audit Details</h4>
      ${agreementBulletList([
        "Audit services and prices named herein are for named scope. Any pages, domains, subdomains, portals, documents, and/or any other screens or content not specifically named are excluded from scope.",
        "Client can increase or decrease the number of pages in scope before this Agreement is executed. Changes after execution are addressed through Addendum (see Scope Acceptance).",
        "Client can add additional pages/screens to audit scope at a cost of $25 to $100 per light page/screen or $100 to $250 per primary page/screen.",
        "Client’s digital assets must remain static (no code changes, content uploads, etc.) while the audit is being conducted. If edits are necessary, Client must let Service Provider know so the evaluation can be timed appropriately.",
        "If any login is required to access content within scope, Client must provide a test account and login details.",
        "The formal evaluation may require submitting forms, creating records, and interacting with features as an end user would. Client is responsible for providing an environment and accounts suitable for this activity. Service Provider is not responsible for records or data created during the audit."
      ])}

      ${expeditedMarkup}

      ${vpatMarkup}

      <h3>Project Deliverables</h3>
      <p>Service Provider will email all document deliverables including reports and documentation.</p>
      ${selectedDeliverablesMarkup}
      <h4>Deliverables License</h4>
      <p>Service Provider retains ownership of its methodologies, templates, evaluation processes, and pre-existing materials used to produce the deliverables. Upon receipt of full payment, Service Provider grants Client a perpetual, non-exclusive, royalty-free, worldwide license to use, reproduce, distribute, and publish the deliverables identified in this Agreement, including the Accessibility Conformance Reports, for Client’s business purposes, including in RFP responses and procurement processes. Deliverables must be presented without alteration and together with the scope, standard, environment, and date of issuance stated within them. This license survives termination or expiration of this Agreement.</p>

      <h3>Project Scope</h3>
      <p>Audit scope includes all content, non-document media (e.g., videos, images) on the URLs and screens named below.</p>
      <p>Scope does not include any documents (PDFs, Word documents, etc.), third-party portals, subdomains, websites, pages, screens, properties, etc. not named below.</p>
      ${selectedScopeMarkup}
      <h4>Scope Acceptance</h4>
      <p>Client has reviewed and agrees to the scope of services described in this Agreement, including all deliverables and pricing. The scope is final upon execution. Any changes Client wishes to make to the scope must be requested and incorporated into this Agreement before it is executed by both parties.</p>
      <p>Changes requested after execution may be addressed through a separate addendum at Service Provider’s discretion and may involve additional fees.</p>
      <h4>Defined Scope</h4>
      <p>The scope of services is limited to the specific pages, screens, documents, and components expressly identified in this Agreement as of the Effective Date (“Defined Scope”). The Defined Scope is fixed and does not extend to Client’s entire website, application, or other digital assets. Any additions, redesigns, replatforms, or material modifications to pages or components within the Defined Scope, or requests to evaluate items outside the Defined Scope, require a separate written agreement or amendment.</p>
      <h4>Ordinary Content Additions</h4>
      <p>Client’s addition of new content that does not alter the Defined Scope (for example, publishing a new blog post or adding a new product page using existing templates and components) does not constitute a scope change and does not obligate Accessible.org to evaluate such content, nor does it void or modify the services provided under this Agreement.</p>
      <h4>Representative Sampling Methodology</h4>
      <p>The Defined Scope is assembled to be representative of Client’s digital asset, selecting pages, screens, and views that reflect the layouts, templates, and components in use across the asset. Because most accessibility issues originate at the template or component level, remediating the issues identified in the audit will, in most cases, resolve the same issues wherever those templates and components appear. For example, issues identified on an audited product page will, once fixed, typically be resolved across all product pages built on the same template.</p>
      <p>Where issues arise from unique content rather than templates (for example, an individual image or video), the findings serve as a guide: Client will know to review similar content types on pages outside the Defined Scope for the same issue patterns.</p>
      <h4>Documentation Scope</h4>
      <p>Any documentation issued by Service Provider in connection with this Agreement, including but not limited to Accessibility Conformance Reports (ACRs), certification, conformance statements, audit reports, and validation reports, will reflect the exact scope, environment, standard, and version stated in this Agreement.</p>
      <p>If the scope includes a staging environment, all documentation will reference the staging environment and will not represent any other environment, including production. Documentation reflecting a different environment, scope, standard, or version requires a separate audit and engagement.</p>

      <h3>Project Cost</h3>
      <h4>Total Cost</h4>
      <p>${proposalInlineText(totalCost, "totalCost", editable)}</p>
      <h4>Cost Breakdown</h4>
      ${selectedCostBreakdownMarkup}
      <p>Cost does not include any services not named under cost breakdown.</p>

      <h3>Project Completion</h3>
      <p>The project is complete when all deliverables identified in this Agreement, and any deliverables added through Addendum, have been delivered to Client. Validation activity and technical support are governed separately by their respective sections of this Agreement and do not affect the determination of project completion.</p>

      <h3>Termination</h3>
      <p>This Agreement may be terminated only by Service Provider, upon written notice to Client. If Service Provider terminates this Agreement, Service Provider will refund all fees paid, less fees for services performed, deliverables delivered, and technical support hours used as of the termination date. Except as provided under Force Majeure, Client may not terminate this Agreement. Except as provided in this section, fees paid are non-refundable.</p>

      <h3>No Vendor Onboarding</h3>
      <p>Service Provider does not participate in vendor onboarding, registration, approval, or qualification processes. Service Provider does not complete vendor portals, security questionnaires, supplier registration forms, background check workflows, insurance verification systems, or similar third-party platforms. Engagements are conducted through the terms of this Agreement only.</p>

      <h3>Payment Terms</h3>
      <p>Payment is due prior to project start. Payment options include wire transfer, crypto, and all payment methods available through Stripe including:</p>
      ${agreementBulletList(["Credit card", "Amazon Pay", "ACH Direct Debit"])}
      <p>Payment is processed securely through Stripe. We do not accept checks or alternative payment methods unless specifically agreed upon in advance.</p>
      <p>For agreements with a Total Cost over $10,000, wire transfer or ACH is the preferred payment method.</p>
      <p>Service Provider does not accept payment through third-party accounts payable or payment platforms (e.g., Bill.com, Rippling, etc.).</p>
      <p>Any purchase order issued by Client is for Client’s internal administrative purposes only, and its terms do not apply to this Agreement.</p>
      <h4>Additional Services and Addendums</h4>
      <p>Additional services pertinent to this project may be added without a new agreement through written Addendum signed by both parties. Each Addendum will identify the additional services and associated cost. Service Provider will issue an invoice covering the added services. All terms of this Agreement remain in full force and apply to the added services.</p>

      <h3>Governing Law</h3>
      <p>This Agreement shall be governed by and construed in accordance with the laws of the State of Texas without giving effect to any choice or conflict of law provision or rule.</p>

      <h3>Dispute Resolution</h3>
      <p>Any dispute arising out of or relating to this Agreement shall be resolved as follows: For claims of $20,000 or less, either party may elect to pursue the matter in small claims court or state court in Bexar County, Texas. For claims exceeding $20,000, the parties agree to first attempt resolution through non-binding mediation in San Antonio, Texas, with costs split equally. If mediation fails to resolve the dispute within 30 days, either party may pursue the matter in state or federal court located in Bexar County, Texas. Client consents to the exclusive jurisdiction and venue of these courts and waives any objection based on forum non conveniens or any other basis. Client further waives any right to a jury trial in any proceeding arising out of or related to this Agreement.</p>
      <p>In any action to enforce this Agreement, the prevailing party shall be entitled to recover its reasonable attorney fees and costs, including expert witness fees and costs of collection. Client agrees that any dispute must be brought in Client’s individual capacity and not as a plaintiff or class member in any purported class action or representative proceeding. If Client is located outside the United States, Client agrees that any dispute shall be resolved under Texas law without regard to conflict of law principles, and Client waives any right to assert foreign law or jurisdiction.</p>

      <h3>Confidentiality</h3>
      <p>Each party agrees to hold in confidence all Confidential Information disclosed by the other party in connection with this Agreement. "Confidential Information" means any non-public information, technical data, or know-how disclosed by either party, whether orally or in writing, that is designated as confidential or that reasonably should be understood to be confidential given the nature of the information.</p>
      <p>The receiving party shall not disclose Confidential Information to any third party without the disclosing party’s prior written consent, except to employees or contractors who need to know such information to perform obligations under this Agreement and who are bound by confidentiality obligations at least as protective as those herein.</p>
      <p>These confidentiality obligations continue for two (2) years from the date of this Agreement, regardless of earlier completion or termination of the services, and terminate upon expiration of that two-year period. Upon written request, the receiving party will delete the disclosing party’s Confidential Information within a reasonable time; there is no obligation to return materials.</p>
      <p>Confidential Information does not include information that: (a) becomes publicly available through no fault of the receiving party; (b) was rightfully known prior to disclosure; (c) is independently developed without use of Confidential Information; or (d) is required to be disclosed by law, provided the receiving party gives prompt written notice to the extent legally permitted. Digital assets and content that Client has made available to the public or to end users generally are not Confidential Information. Client’s use of deliverables is governed by the Deliverables License.</p>
      <p>If the parties have executed a mutual non-disclosure agreement, it remains in effect and governs Confidential Information together with this section.</p>
      <p>Service Provider does not publicly identify its clients. Client is free to share that it has worked with Service Provider. If Service Provider inadvertently discloses Client’s Confidential Information or identifies Client, Service Provider will notify Client by email.</p>

      <h3>No Third-Party Beneficiaries</h3>
      <p>This Agreement is between Service Provider and Client only. No other person or entity, including but not limited to end users, website visitors, or plaintiffs in accessibility lawsuits, has any rights under this Agreement or may make any claims against Service Provider based on the services provided. Client shall not represent to any third party that Service Provider’s audit creates any warranties or obligations to anyone other than Client.</p>

      <h3>Limitation of Liability</h3>
      <p>Notwithstanding anything to the contrary contained in this Agreement, the aggregate liability of either party for any claim, loss, damage, or expense of any kind arising out of or related to this Agreement shall not exceed the total amount paid by Client to Service Provider under this Agreement. Under no circumstances shall either party be liable for any consequential, incidental, indirect, special, punitive, or exemplary damages arising from or related to this Agreement or the services provided, including but not limited to damages from accessibility-related lawsuits, regulatory fines or penalties, lost profits, lost business opportunities, reputational harm, costs of remediation efforts, loss of use, loss of data, or business interruption, whether in an action in contract, tort, or otherwise, even if such party has been advised of the possibility of such damages.</p>
      <p>This limitation applies regardless of whether such damages were foreseeable and whether any remedy fails of its essential purpose. Client acknowledges that Service Provider’s fees reflect this allocation of risk and that Service Provider would not enter into this Agreement without these limitations. Client waives any right to claim that Service Provider’s audit was deficient, incomplete, or incorrect as a defense in any accessibility-related legal action brought against Client by third parties. The remedies stated in this Agreement are Client’s sole and exclusive remedies, and Service Provider’s entire liability for any claim related to this Agreement shall be limited to the remedies expressly provided herein.</p>

      <h3>Assumption of Risk and No Warranty</h3>
      <p>Client acknowledges that accessibility compliance is subject to varying interpretations by courts, regulatory agencies, and other entities. Service Provider’s audit represents a technical evaluation based on the above named WCAG standard at a specific point in time and does not constitute a warranty or guarantee of legal compliance with the ADA, Section 508, any other digital accessibility laws or regulations, or protection from lawsuits.</p>
      <p>Client assumes all risk associated with the implementation, non-implementation, or modification of Service Provider’s recommendations. Service Provider expressly disclaims all warranties, express or implied, including but not limited to implied warranties of merchantability, fitness for a particular purpose, or compliance with any legal standards. Client acknowledges that an audit is an extensive and time-consuming process conducted by a technical accessibility expert and may not identify every accessibility issue. Service Provider shall not be liable for any issues arising from any code, integrations, content, and/or for changes made to the audited properties. Client agrees that Service Provider’s role is limited to technical evaluation and that WCAG conformance and legal compliance remains Client’s sole responsibility.</p>

      <h3>Indemnification</h3>
      <p>Client agrees to indemnify, defend, and hold harmless Service Provider, its officers, employees, agents, and subcontractors from and against all claims, demands, losses, costs, damages, actions, suits, or proceedings brought by third parties arising out of or related to Client’s website, application, or digital properties, including but not limited to accessibility-related lawsuits, regulatory actions, or user complaints. This includes claims arising from Client’s implementation or non-implementation of Service Provider’s recommendations and any changes made to the audited properties after delivery of the audit report. This indemnification obligation survives termination of this Agreement and includes reasonable attorney fees and costs incurred by Service Provider in defending against such claims.</p>

      <h3>Force Majeure</h3>
      <p>Neither party shall be liable for any failure or delay in performing its obligations under this Agreement to the extent such failure or delay results from circumstances beyond the reasonable control of the affected party, including but not limited to acts of God, natural disasters, pandemics, government actions, war, terrorism, labor disputes, or internet or infrastructure failures. The affected party shall provide prompt written notice and use commercially reasonable efforts to resume performance. If a force majeure event continues for more than 60 days, either party may terminate this Agreement upon written notice.</p>

      <h3>Statute of Limitations</h3>
      <p>Any claim or cause of action arising out of or related to this Agreement must be brought within one (1) year after the cause of action accrues, regardless of any longer statute of limitations period that might otherwise apply. Client waives any right to assert claims after this one-year period. A cause of action accrues when Service Provider delivers the audit report or when services are terminated, whichever occurs first. This one-year limitation period applies even if Client discovers or reasonably should have discovered the claim at a later date.</p>

      <h3>Survival of Terms</h3>
      <p>The following provisions shall survive termination or expiration of this Agreement: Limitation of Liability, Assumption of Risk and No Warranty, Indemnification, Statute of Limitations, No Third-Party Beneficiaries, Governing Law, Confidentiality (for the period stated in that section), Deliverables License, Dispute Resolution, and any payment obligations.</p>

      <h3>Modification and Waiver</h3>
      <p>No modification of this Agreement shall be valid unless in writing and signed by both parties. No waiver of any provision of this Agreement shall be deemed or shall constitute a waiver of any other provision, whether or not similar, nor shall any waiver constitute a continuing waiver. Service Provider’s failure to enforce any right or provision shall not be deemed a waiver of such right or provision.</p>

      <h3>Assignment</h3>
      <p>Neither party may assign this Agreement without the prior written consent of the other party; provided, however, that either party may assign this Agreement without such consent to an affiliate or to a successor in interest in connection with a merger, reorganization, or sale of all or substantially all of its assets.</p>

      <h3>Notices</h3>
      <p>All notices required under this Agreement must be sent by email to the addresses on file for each party. A notice is deemed received on the first business day after it is sent unless the sending party receives a delivery failure message. Each party is responsible for keeping its email address current and providing written notice of any change.</p>

      <h3>Severability</h3>
      <p>If any provision of this Agreement is held by a court of competent jurisdiction to be invalid, illegal, or unenforceable, such provision shall be modified to the minimum extent necessary to make it valid, legal, and enforceable, or if such modification is not possible, such provision shall be severed from this Agreement. The invalidity of such provision shall not affect the validity of the remaining provisions of this Agreement, which shall remain in full force and effect.</p>

      <h3>Entire Agreement</h3>
      <p>This Agreement contains the entire agreement between the parties and supersedes all prior agreements and understandings, both written and oral, with respect to the subject matter hereof, except that any mutual non-disclosure agreement between the parties remains in effect.</p>

      <h3>Execution</h3>
      <p>In Witness Whereof, the parties have executed this Agreement as of the date first above written.</p>
      <h4>Accessible.org, LLC</h4>
      <div class="provider-signature-block">
        <div class="provider-signature" role="img" aria-label="Signature of Kris Rivenburgh">Kris Rivenburgh</div>
        <div class="provider-signature-line" aria-hidden="true"></div>
        <p><strong>Name:</strong> Kris Rivenburgh<br /><strong>Title:</strong> Founder, Accessible.org<br /><strong>Date:</strong> ${escapeHtml(details.agreementDate || todayIsoDate())}</p>
      </div>
    </div>
  `;
}

function renderPublicSignaturePanel({ alreadySigned, canSign, payload, recipientName, signedDetails, signedAt }) {
  return `
    <div class="proposal-authorized-row">
      <span>Duly authorized, for and on behalf of the Customer</span>
    </div>
    <div class="proposal-signature-area">
      ${!canSign ? `
        <section class="proposal-sign-panel">
          <p class="helper">This document is view-only.</p>
        </section>
      ` : alreadySigned ? `
        <section class="proposal-sign-panel proposal-signed-panel">
          <div class="signed-agreement-summary">
            <strong>Document signed</strong>
            <div class="signature-field-grid">
              ${signedDetails?.typedSignature && signedDetails.typedSignature !== "Drawn signature" ? `<p><span>Signature</span><strong>${escapeHtml(signedDetails.typedSignature)}</strong></p>` : ""}
              <p><span>Name</span><strong>${escapeHtml(signedDetails?.signerName || recipientName)}</strong></p>
              <p><span>Title</span><strong>${escapeHtml(signedDetails?.signerTitle || "-")}</strong></p>
              <p><span>Date</span><strong>${escapeHtml(signedDetails?.signatureDate || payload.recipient?.signed_at || "-")}</strong></p>
              <p><span>Signed at</span><strong>${escapeHtml(signedAt ? formatTime(signedAt) : "-")}</strong></p>
            </div>
            ${signedDetails?.signatureImage ? `<img class="signed-signature-image" src="${escapeHtml(signedDetails.signatureImage)}" alt="Drawn signature" />` : ""}
            <button class="secondary" type="button" data-download-signed-pdf>Print / Download signed PDF</button>
          </div>
        </section>
      ` : `
        <form class="proposal-sign-panel" id="publicSignatureForm">
          <p>I, ${escapeHtml(recipientName)}, agree to the terms of this document and consent to use the signature below as my digital signature.</p>
          <div class="proposal-sign-tabs" role="tablist" aria-label="Signature method">
            <button type="button" class="${publicSignatureDraftValue("signatureMode", "typing") === "typing" ? "active" : ""}" data-signature-mode-button="typing">▣ Sign by typing</button>
            <button type="button" class="${publicSignatureDraftValue("signatureMode", "typing") === "drawing" ? "active" : ""}" data-signature-mode-button="drawing">✎ Sign by drawing</button>
          </div>
          <div data-signature-mode="typing" ${publicSignatureDraftValue("signatureMode", "typing") === "typing" ? "" : "hidden"}>
            <label class="field"><span>Signature</span><input name="typedSignature" value="${escapeHtml(publicSignatureDraftValue("typedSignature"))}" autocomplete="off" /></label>
          </div>
          <div class="signature-drawing-panel" data-signature-mode="drawing" ${publicSignatureDraftValue("signatureMode", "typing") === "drawing" ? "" : "hidden"}>
            <span class="field-label">Draw your signature</span>
            <canvas class="signature-canvas" data-signature-canvas width="720" height="220" aria-label="Draw your signature"></canvas>
            <input name="signatureImage" type="hidden" value="${escapeHtml(publicSignatureDraftValue("signatureImage"))}" />
            <button class="link-button" type="button" data-clear-signature>Clear drawing</button>
          </div>
          <div class="signature-field-grid">
            <label class="field"><span>Name</span><input name="signerName" value="${escapeHtml(publicSignatureDraftValue("signerName", recipientName))}" required autocomplete="name" /></label>
            <label class="field"><span>Title</span><input name="signerTitle" value="${escapeHtml(publicSignatureDraftValue("signerTitle"))}" required autocomplete="organization-title" /></label>
            <label class="field"><span>Date</span><input name="signatureDate" type="date" value="${escapeHtml(publicSignatureDraftValue("signatureDate", new Date().toISOString().slice(0, 10)))}" required /></label>
          </div>
          <button class="primary" type="submit">Accept and sign</button>
        </form>
      `}
    </div>
  `;
}

function officeDocumentViewerUrl(documentUrl) {
  return documentUrl
    ? `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(documentUrl)}`
    : "";
}

function uploadedWordPreviewMarkup(documentUrl, title = "Uploaded Word document", fallbackUrl = documentUrl) {
  return `<div class="uploaded-word-preview" data-uploaded-word-preview="${escapeHtml(documentUrl)}" data-uploaded-word-fallback="${escapeHtml(fallbackUrl || documentUrl)}" data-uploaded-word-title="${escapeHtml(title)}"><p class="helper">Loading document preview…</p></div>`;
}

let uploadedWordPreviewLibraryPromise = null;

function loadUploadedWordPreviewLibrary() {
  if (window.docx?.renderAsync) return Promise.resolve(window.docx);
  if (uploadedWordPreviewLibraryPromise) return uploadedWordPreviewLibraryPromise;
  uploadedWordPreviewLibraryPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://unpkg.com/docx-preview@0.3.3/dist/docx-preview.min.js";
    script.async = true;
    script.onload = () => window.docx?.renderAsync ? resolve(window.docx) : reject(new Error("Word preview library unavailable."));
    script.onerror = () => reject(new Error("Word preview library could not be loaded."));
    document.head.appendChild(script);
  });
  return uploadedWordPreviewLibraryPromise;
}

async function renderUploadedWordPreview(container) {
  const documentUrl = container.dataset.uploadedWordPreview;
  const fallbackUrl = container.dataset.uploadedWordFallback || documentUrl;
  const title = container.dataset.uploadedWordTitle || "Uploaded Word document";
  if (!documentUrl || container.dataset.uploadedWordPreviewLoaded === "true") return;
  container.dataset.uploadedWordPreviewLoaded = "true";
  try {
    const response = await fetch(documentUrl, { cache: "no-store" });
    if (!response.ok) throw new Error(`Word document request failed: ${response.status}`);
    const documentBuffer = await response.arrayBuffer();
    const docx = await loadUploadedWordPreviewLibrary();
    container.replaceChildren();
    await docx.renderAsync(documentBuffer, container, null, {
      breakPages: true,
      renderHeaders: true,
      renderFooters: true,
      renderFootnotes: true
    });
  } catch (error) {
    const viewerUrl = officeDocumentViewerUrl(fallbackUrl);
    container.innerHTML = viewerUrl
      ? `<iframe class="uploaded-proposal-document-frame" title="${escapeHtml(title)}" src="${escapeHtml(viewerUrl)}"></iframe><p class="helper">The document preview is shown in the Word viewer.</p>`
      : `<p class="helper">The document could not be previewed here. Download the original Word file to view it.</p>`;
  }
}

function attachUploadedWordPreviews() {
  document.querySelectorAll("[data-uploaded-word-preview]").forEach((container) => {
    renderUploadedWordPreview(container);
  });
}

function renderPublicUploadedProposal(payload, agreementDetails, { alreadySigned, canSign, recipientName, signedDetails, signedAt }) {
  const uploadedMnda = signatureDocumentKind(agreementDetails) === "uploaded-mnda";
  const documentLabel = uploadedMnda ? "MNDA" : "proposal";
  const fileName = agreementDetails.uploadedFileName || payload.document?.file_name || payload.document?.title || `Uploaded ${documentLabel}.docx`;
  const documentUrl = payload.document_url || agreementDetails.uploadedFileUrl || "";
  const previewUrl = payload.document_preview_url || documentUrl;
  const title = agreementDetails.title || payload.document?.title || fileName;
  root.innerHTML = `
    <main class="proposal-site uploaded-proposal-site">
      <aside class="proposal-sidebar">
        ${brandLogo("signin")}
        <nav class="proposal-sidebar-nav" aria-label="Proposal sections">
          <button type="button" class="active" data-proposal-page="uploaded-document">${documentLabel}</button>
        </nav>
      </aside>
      <div class="proposal-document">
        <section class="proposal-section uploaded-proposal-section" id="uploaded-document">
          <h1>${escapeHtml(title)}</h1>
          <div class="uploaded-proposal-viewer">
            ${documentUrl ? uploadedWordPreviewMarkup(previewUrl, title, documentUrl) : `<p class="helper">The Word file is temporarily unavailable. Contact the sender for a new link.</p>`}
            ${documentUrl ? `<p class="uploaded-proposal-download"><a class="secondary" href="${escapeHtml(documentUrl)}" download="${escapeHtml(fileName)}" target="_blank" rel="noopener noreferrer">Download Word ${documentLabel}</a></p>` : ""}
          </div>
          ${renderPublicSignaturePanel({ alreadySigned, canSign, payload, recipientName, signedDetails, signedAt })}
        </section>
      </div>
      ${toastHtml()}
    </main>
  `;
  attachPublicSignatureEvents();
  attachUploadedWordPreviews();
}

function renderPublicSignature() {
  const payload = state.publicSignature;
  if (!payload) {
    const errorMessage = state.publicSignatureError || "This signing link could not be loaded. Please request a fresh link.";
    const needsSignIn = /sign in|recipient portal account|different recipient account/i.test(errorMessage);
    root.innerHTML = needsSignIn ? `
      <main class="signin-shell">
        <form class="signin-card" id="signinForm">
          ${brandLogo("signin")}
          <h1>Sign in to open proposal</h1>
          <p class="helper">${escapeHtml(errorMessage)}</p>
          <label class="field">
            <span>Email Address</span>
            <input name="email" type="email" autocomplete="email" required />
          </label>
          <label class="field">
            <span>Password</span>
            <input name="password" type="password" autocomplete="current-password" required />
          </label>
          <label class="password-toggle">
            <input type="checkbox" data-toggle-password="password" />
            <span>Show Password</span>
          </label>
          <button class="primary" type="submit">Sign In and Open Proposal</button>
          <div class="signin-actions">
            <button class="link-button" type="button" data-action="forgot-password">Forgot Password?</button>
          </div>
        </form>
        ${toastHtml()}
      </main>
    ` : `
      <main class="signin-shell">
        <section class="signin-card">
          ${brandLogo("signin")}
          <h1>Proposal link unavailable</h1>
          <p class="helper">${escapeHtml(errorMessage)}</p>
          ${toastHtml()}
        </section>
      </main>
    `;
    if (needsSignIn) attachSignInEvents();
    return;
  }
  const alreadySigned = payload.recipient?.status === "signed";
  const canSign = payload.recipient?.role === "signer";
  const agreement = payload.agreement || {};
  const recipientName = payload.recipient?.name || payload.recipient?.email || "recipient";
  const agreementTitle = agreement.title || payload.document?.title || "Proposal";
  const agreementDetails = parseAgreementDetailsFromSnapshot(agreement, payload);
  const documentKind = signatureDocumentKind(agreementDetails);
  const standaloneMnda = documentKind === "mnda";
  const uploadedProposal = documentKind === "uploaded";
  const uploadedMnda = documentKind === "uploaded-mnda";
  if (uploadedMnda) {
    renderPublicUploadedProposal(payload, agreementDetails, {
      alreadySigned,
      canSign,
      recipientName,
      signedDetails: signedSignatureDetails(payload),
      signedAt: payload.recipient?.signed_at
        || [...(payload.events || [])].reverse().find((event) => event.event_type === "signed")?.created_at
        || ""
    });
    return;
  }
  const signedDetails = signedSignatureDetails(payload);
  const signedAt = payload.recipient?.signed_at
    || [...(payload.events || [])].reverse().find((event) => event.event_type === "signed")?.created_at
    || "";
  const uploadedProposalFileName = agreementDetails.uploadedFileName
    || payload.document?.file_name
    || payload.document?.title
    || "Uploaded proposal.docx";
  const uploadedProposalDocumentUrl = payload.document_url || agreementDetails.uploadedFileUrl || "";
  const uploadedProposalPreviewUrl = payload.document_preview_url || uploadedProposalDocumentUrl;
  const proposalPages = standaloneMnda
    ? ["mnda"]
    : ["services", "training", "about", "terms"];
  const activeProposalPage = proposalPages.includes(state.publicProposalPage)
    ? state.publicProposalPage
    : standaloneMnda ? "mnda" : "services";
  state.publicProposalPage = activeProposalPage;
  const proposalSectionClass = (page) => `proposal-section${page === activeProposalPage ? "" : " proposal-section-hidden"}`;
  const proposalNavButton = (page, label) => `
    <button type="button" class="${page === activeProposalPage ? "active" : ""}" data-proposal-page="${page}">${label}</button>
  `;
  root.innerHTML = `
    <main class="proposal-site">
      <aside class="proposal-sidebar">
        ${brandLogo("signin")}
        <nav class="proposal-sidebar-nav" aria-label="Proposal sections">
          ${standaloneMnda ? proposalNavButton("mnda", "MNDA") : `
            ${proposalNavButton("services", "Services")}
            ${proposalNavButton("training", "Training")}
            ${proposalNavButton("about", "About")}
            ${proposalNavButton("terms", alreadySigned ? "Agreement" : "Terms")}
          `}
        </nav>
      </aside>

      <div class="proposal-document">
        <section class="${proposalSectionClass("services")}" id="services">
          <h1>Services</h1>
          <p class="proposal-service-lede">Accessible.org can help make your website, app, or other digital asset meet WCAG 2.1 AA or 2.2 AA standards and follow best practices in ADA compliance.</p>
          <div class="proposal-service-hero">
            <div>
              <span class="proposal-eyebrow">Accessibility + compliance</span>
              <h3>Expert work, clear scope, no surprises.</h3>
              <p>Our services are built around detailed manual evaluations, practical remediation guidance, and documentation your team can use.</p>
              <a class="proposal-media-link" href="https://accessible.org/services/" target="_blank" rel="noopener">Explore all services at Accessible.org</a>
            </div>
            <img src="https://i0.wp.com/accessible.org/wp-content/uploads/2024/09/Phone-Tilted.png?resize=567%2C659&amp;ssl=1" alt="A phone showing an accessibility review" />
          </div>
          <div class="proposal-service-details">
            <article>
              <h2>Audits</h2>
              <p>We evaluate your digital asset against WCAG 2.1 AA or 2.2 AA using manual screen reader, keyboard, touch, visual, code, contrast, browser, and device testing.</p>
              <p class="proposal-service-price">Cost: $100–$250 per page or screen; $25–$100 for light pages or screens.</p>
            </article>
            <article>
              <h2>VPATs / ACRs</h2>
              <p>We complete a VPAT and issue an Accessibility Conformance Report (ACR) that documents your product’s accessibility status for procurement and compliance conversations.</p>
              <p class="proposal-service-price">Cost: $350 WCAG edition; $550 Section 508; $650 EU; $950 INT, in addition to audit cost.</p>
            </article>
            <article>
              <h2>Technical Support</h2>
              <p>Technical experts validate fixes, support remediation, answer implementation questions, and help your team complete the project successfully.</p>
              <p class="proposal-service-price">Cost: $195/hour, minimum 3 hours.</p>
            </article>
            <article>
              <h2>Certification</h2>
              <p>Certification documents can include statements of conformance, partial conformance, Accessible.org certification, or a recorded user-testing session to document project progress.</p>
              <p class="proposal-service-price">Cost: Issued when the required conformance conditions are met; not sold separately.</p>
            </article>
            <article>
              <h2>User Testing</h2>
              <p>Professionals with disabilities use assistive technologies to evaluate your digital assets. Sessions are recorded and include up to 10 pages or screens, capped at 30 minutes after remediation.</p>
              <p class="proposal-service-price">Cost: $550 per session; $450 per session with an audit.</p>
            </article>
            <article>
              <h2>Document Remediation</h2>
              <p>We remediate PDFs, Word, PowerPoint, Canva-generated files, and other documents to meet WCAG 2.2 AA and PDF/UA standards.</p>
              <p class="proposal-service-price">Cost: Starts at $7/page.</p>
            </article>
            <article>
              <h2>Expedited Accessibility</h2>
              <p>Rush accessibility services support urgent deadlines. Some document or PDF remediation requests can be completed the same day or overnight.</p>
              <p class="proposal-service-price">Cost: $250–$750 depending on document size and content.</p>
            </article>
            <article>
              <h2>Custom Accessibility Statement</h2>
              <p>Kris Rivenburgh creates a custom accessibility statement aligned with your organization’s policy, commitment, and current accessibility efforts.</p>
              <p class="proposal-service-price">Cost: $250 to start; varies by project request.</p>
            </article>
          </div>
        </section>

        <section class="${proposalSectionClass("training")}" id="training">
          <h2>Training</h2>
          <div class="proposal-training-content">
            <div class="proposal-training-table-wrap">
              <table class="proposal-training-table">
                <thead>
                  <tr>
                    <th>WCAG Course Features &amp; Benefits</th>
                    <th>Description</th>
                    <th>Benefit</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th>Video &amp; Text Explanations</th>
                    <td>Comprehensive coverage of WCAG 2.1 AA and 2.2 AA success criteria</td>
                    <td>Reinforced learning through video and text</td>
                  </tr>
                  <tr>
                    <th>Plain English Explanations</th>
                    <td>Simple, jargon-free lessons</td>
                    <td>Understand complex accessibility concepts easily</td>
                  </tr>
                  <tr>
                    <th>Practical Code Examples</th>
                    <td>Real-world application examples</td>
                    <td>Apply knowledge immediately to actual projects</td>
                  </tr>
                  <tr>
                    <th>Excel Spreadsheet Checklist</th>
                    <td>Detailed and sortable conformance checklist</td>
                    <td>Valuable reference sheets for projects and processes</td>
                  </tr>
                  <tr>
                    <th>Certificate of Completion</th>
                    <td>ADACompliance.net official certification</td>
                    <td>Demonstrate expertise and training completion</td>
                  </tr>
                  <tr>
                    <th>Self-Paced Learning</th>
                    <td>Organized, straightforward, easy-to-understand structure</td>
                    <td>Learn at your own speed and schedule</td>
                  </tr>
                  <tr>
                    <th>Legal Compliance</th>
                    <td>Supports Section 508, Section 504, ADA, AODA, HB21-1110, and EAA</td>
                    <td>Meet various accessibility compliance requirements</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <h3>Web Accessibility Training</h3>
            <div class="proposal-training-block">
              <p>Web accessibility training is crucial for reaching and maintaining WCAG 2.1 AA conformance, reducing the cost of digital accessibility, and being compliant with the law. We offer both live workshops and on-demand courses.</p>
              <p>To start learning right now, sign up for our <a href="https://adacompliance.net/course/wcag-course" target="_blank" rel="noopener">WCAG Course</a> at ADACompliance.net. This course is perfect for individuals or teams who want to learn WCAG 2.1 AA and/or WCAG 2.2 AA.</p>
            </div>

            <h3>WCAG Course</h3>
            <div class="proposal-training-block">
              <p>The WCAG Course includes individual lessons for all 50 WCAG 2.1 AA success criteria as well as the 6 new success criteria in WCAG 2.2 AA.</p>
              <p>Each lesson contains simple, easy to understand explanations of what is required for each success criterion. The video and text explanations make it easy for anyone to learn what is required, even non-technical beginners who know nothing about accessibility.</p>
              <p>Each lesson links to the official W3C documentation and, where applicable, includes curated helpful resources in case your team wants to explore the success criterion further.</p>
            </div>

            <h3>Application of Principles</h3>
            <div class="proposal-training-block">
              <p>While the principles outlined in these requirements are designed for web content such as websites, web pages, web apps, videos, and images, they are also applicable to all digital assets, including mobile apps, software, and documents.</p>
            </div>

            <h3>Compliance with Digital Accessibility Laws</h3>
            <div class="proposal-training-block">
              <p>Given that WCAG conformance is mandated by almost all digital accessibility laws, the WCAG Course can help your team in working towards compliance with many different laws and regulations including:</p>
              <ul>
                <li>ADA Title II</li>
                <li>Section 504</li>
                <li>Section 508</li>
                <li>AODA</li>
                <li>HB21-1110</li>
                <li>European Accessibility Act (EAA)</li>
              </ul>
            </div>

            <h3>Supplemental Materials</h3>
            <div class="proposal-training-block">
              <p>To help your team put WCAG into practice, the course includes:</p>
              <ul>
                <li>Accessibility workflows for designers, developers, and content editors.</li>
                <li>A master WCAG checklist in Excel spreadsheet format.</li>
                <li>WCAG in Chunks, which groups similar success criteria together.</li>
              </ul>
              <p>These downloads give your organization the reminders and easy reference points they need when coding, designing, or creating content.</p>
            </div>

            <h3>Course Design</h3>
            <div class="proposal-training-block">
              <p>This highly organized, self-paced course features modules that divide success criteria for WCAG 2.0 AA, 2.1 AA, and 2.2 AA, allowing your team to progress from foundational accessibility to newer success criteria.</p>
              <p>We have designed this course to be as efficient and effective as possible, enabling your team to learn accessibility in less time and retain more of the information.</p>
            </div>

            <h3>ADA Compliance Course</h3>
            <div class="proposal-training-block">
              <p>Our <a href="https://accessible.org/ada-compliance-course/" target="_blank" rel="noopener">ADA Compliance Course</a> teaches prioritizing website accessibility issues from a strategic, legal point of view. The lessons are ordered in the recommended order to prevent lawsuits and explain exactly how to find and fix each issue. This course is also on-demand so you can begin learning right now.</p>
            </div>

            <h3>Course Content and Structure</h3>
            <div class="proposal-training-block">
              <p>The ADA Compliance Course centers around individual lessons for the 15 most commonly claimed accessibility issues in website accessibility lawsuits.</p>
              <p>Each of the primary lessons is dedicated to a single issue and details:</p>
              <ul>
                <li>What the issue is</li>
                <li>What role is responsible</li>
                <li>How to find it</li>
                <li>How to fix it</li>
                <li>Code examples</li>
                <li>Potential defenses</li>
              </ul>
              <p>The course also features lessons on how to get started, strategy, mindset, and additional claims.</p>
            </div>

            <h3>Course Logic</h3>
            <div class="proposal-training-block">
              <p>The ADA Compliance Course is premised upon the idea that if you remediate all of the most commonly claimed issues from the most active plaintiffs’ law firms, you will significantly reduce your risk of being sued.</p>
              <p>Accessible.org has researched hundreds of lawsuits filed by the most active plaintiffs’ law firms and distilled those findings and recommendations into this course.</p>
            </div>

            <h3>Supplemental Materials</h3>
            <div class="proposal-training-block">
              <p>This course includes an ADA Compliance Course checklist, Issue Roles download, Issues Summary download, Interactive Elements in a Nutshell, and actual complaints filed in court.</p>
              <p>These supplemental materials are excellent references as your digital team works through the course.</p>
            </div>

            <h3>Course Design</h3>
            <div class="proposal-training-block">
              <p>This course is methodical, detailed, and straightforward. The core message is that you must proactively fix accessibility issues as fast as possible.</p>
              <p>The ADA Compliance Course is an excellent complement to the WCAG Course. As you implement the lessons and resolve issues on your website one-by-one, you will incrementally reduce your risk of being sued.</p>
            </div>

          </div>
        </section>

        <section class="${proposalSectionClass("about")}" id="about">
          <h2>About</h2>
          <div class="proposal-about-content">
            <div class="proposal-about-hero">
              <div>
                <span class="proposal-eyebrow">Client-first accessibility</span>
                <h3>Clear guidance. Practical expertise. Better outcomes.</h3>
                <p>Accessible.org helps organizations make digital assets WCAG conformant and compliant while building internal accessibility knowledge.</p>
              </div>
              <img src="https://i0.wp.com/accessible.org/wp-content/uploads/2025/06/author-image-Kris.jpg?ssl=1&amp;w=1200" alt="Kris Rivenburgh, founder of Accessible.org" />
            </div>
            <p>Accessible.org, LLC is a U.S. based digital accessibility company that puts clients first. Founded by Kris Rivenburgh, an attorney and author of The ADA Book and Digital Accessibility and Compliance, Accessible.org provides audit and VPAT services to clients across the world.</p>
            <p>We help clients make their digital assets WCAG conformant and compliant while building internal accessibility knowledge.</p>

            <h3>Our Approach</h3>
            <div class="proposal-content-box">
              <p>We take a contrarian approach to sales and marketing. Instead of email campaigns, sales calls, forced demos, long-term contracts, and outreach, we focus on:</p>
              <ul>
                <li>Education and free resources</li>
                <li>À la carte services</li>
                <li>Complete transparency</li>
                <li>Saving clients time</li>
              </ul>
              <p>This client-first model prioritizes sustainable growth and reliable service over short-term profits.</p>
            </div>

            <h3>Our Team</h3>
            <p>Our accessibility specialists combine legal, technical, and practical expertise. Kris Rivenburgh has studied accessibility and compliance for years to ensure clients receive accurate, actionable information. Our auditors are certified DHS Trusted Testers.</p>
            <p><strong>Note:</strong> The DHS Trusted Tester certification process is rigorous and often takes 1 to 2 months to complete. Participants work through an estimated 40 to 80 hours of training, incremental exams, a practice exam, and a final certification exam requiring a score of 85% or higher. The mandatory window for completing the full program is 6 months (180 days).</p>

            <h3>Innovating with AI</h3>
            <p>At Accessible.org Labs, we are pioneering the use of real AI in accessibility. We are the first company to develop AI generated VPATs built from real, fully manual audits, not automated scans. Inside Accessibility Tracker, AI powers progress reports, project insights, and an AI Consultant that helps teams understand and resolve accessibility issues in real time. We use AI to make accessibility faster and more efficient without replacing the manual expertise that accurate conformance requires.</p>
            <p>We are researching and developing to advance AI hybrid accessibility audits by 2027.</p>

            <h3>Our Products</h3>
            <p>Accessibility Tracker is our project platform built for teams that need to track, manage, and resolve accessibility issues across audits and projects.</p>
            <p>Accessibility Base is our directory marketplace connecting organizations with accessibility professionals, products, and services.</p>

            <h3>Who We Serve</h3>
            <p>We work with organizations of all sizes, from small businesses working on their new Shopify store to Fortune 500 companies managing complex digital assets. Our clients include governments, non-profits, corporations, solo entrepreneurs, startups, professionals, media companies, universities, and retail brands.</p>
            <p>Reach out and we’ll reply right away.</p>
          </div>
        </section>

        ${standaloneMnda ? `
        <section class="${proposalSectionClass("mnda")} proposal-mnda-section" id="mnda">
          ${renderMndaTerms(agreementDetails)}
          ${standaloneMnda ? renderPublicSignaturePanel({ alreadySigned, canSign, payload, recipientName, signedDetails, signedAt }) : ""}
        </section>
        ` : ""}

        ${standaloneMnda ? "" : `<section class="${proposalSectionClass("terms")} proposal-terms-section" id="terms">
          <h2>${uploadedProposal ? escapeHtml(agreementTitle) : "Accessibility Services Agreement"}</h2>
          ${uploadedProposal ? `
            <div class="uploaded-proposal-viewer">
              ${uploadedProposalDocumentUrl ? uploadedWordPreviewMarkup(uploadedProposalPreviewUrl, agreementTitle || uploadedProposalFileName, uploadedProposalDocumentUrl) : `<p class="helper">The Word file is temporarily unavailable. Contact the sender for a new link.</p>`}
              ${uploadedProposalDocumentUrl ? `<p class="uploaded-proposal-download"><a class="secondary" href="${escapeHtml(uploadedProposalDocumentUrl)}" download="${escapeHtml(uploadedProposalFileName)}" target="_blank" rel="noopener noreferrer">Download Word proposal</a></p>` : ""}
            </div>
          ` : renderAgreementTerms(agreementDetails)}
          ${renderPublicSignaturePanel({ alreadySigned, canSign, payload, recipientName, signedDetails, signedAt })}
        </section>`}
      </div>
      ${toastHtml()}
    </main>
  `;
  attachPublicSignatureEvents();
  attachUploadedWordPreviews();
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function aiAssistantContext() {
  const request = state.activeRequest
    ? {
      title: state.activeRequest.title || "",
      description: state.activeRequest.description || "",
      serviceType: state.activeRequest.service_type || "",
      status: state.activeRequest.status || ""
    }
    : null;
  const recentMessages = (state.messages || []).slice(-12).map((message) => ({
    role: message.is_internal ? "internal" : (message.profiles?.role === "client" ? "client" : "team"),
    message: String(message.message || "").slice(0, 1200),
    createdAt: message.created_at || ""
  }));
  return JSON.stringify({ request, recentMessages }).slice(0, 12000);
}

function aiAssistantInlineMarkup(value) {
  let text = escapeHtml(value);
  const markdownLinks = [];
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gi, (_match, label, url) => {
    const token = `__AI_LINK_${markdownLinks.length}__`;
    markdownLinks.push(`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`);
    return token;
  });
  text = text.replace(/`([^`]+)`/g, "<code>$1</code>");
  text = text.replace(/(https?:\/\/[^\s<]+)/gi, (url) => {
    if (url.includes('href="') || url.includes('">')) return url;
    const trailingMatch = url.match(/[.,!?;:'")\]}]+$/);
    const punctuation = trailingMatch?.[0] || "";
    const cleanUrl = punctuation ? url.slice(0, -punctuation.length) : url;
    return `<a href="${cleanUrl}" target="_blank" rel="noopener noreferrer">${cleanUrl}</a>${punctuation}`;
  });
  return text
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, "<em>$1</em>")
    .replace(/(?<!_)_([^_]+)_(?!_)/g, "<em>$1</em>")
    .replace(/__AI_LINK_(\d+)__/g, (_match, index) => markdownLinks[Number(index)] || "");
}

function aiAssistantResponseMarkup(value) {
  const lines = String(value || "").replace(/\r\n?/g, "\n").split("\n");
  const output = [];
  let listType = "";
  const closeList = () => {
    if (listType) output.push(`</${listType}>`);
    listType = "";
  };

  lines.forEach((line) => {
    const heading = line.match(/^\s*(#{1,3})\s+(.+?)\s*$/);
    const bullet = line.match(/^\s*[-*]\s+(.+)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.+)$/);
    if (!line.trim()) {
      closeList();
      return;
    }
    if (heading) {
      closeList();
      const level = Math.min(3, heading[1].length);
      output.push(`<h${level}>${aiAssistantInlineMarkup(heading[2])}</h${level}>`);
      return;
    }
    if (bullet || numbered) {
      const nextType = bullet ? "ul" : "ol";
      if (listType !== nextType) {
        closeList();
        listType = nextType;
        output.push(`<${listType}>`);
      }
      output.push(`<li>${aiAssistantInlineMarkup((bullet || numbered)[1])}</li>`);
      return;
    }
    closeList();
    output.push(`<p>${aiAssistantInlineMarkup(line)}</p>`);
  });
  closeList();
  return output.join("") || `<p>${escapeHtml(value || "")}</p>`;
}

function aiAssistantLeadDraftMarkup(draft, missingFields = []) {
  const missing = Array.isArray(missingFields) ? missingFields : [];
  const canCreate = canManageRequests() && !missing.length;
  const rows = [
    ["Organization", draft.organizationName],
    ["Contact", draft.contactName],
    ["Email", draft.contactEmail],
    ["Invoice email", draft.invoiceEmail],
    ["Request", draft.title],
    ["Service", draft.serviceType],
    ["Description", draft.description]
  ].filter(([, value]) => value);
  return `
    <section class="ai-assistant-lead-draft" aria-label="Extracted lead draft">
      <strong>Extracted lead</strong>
      <dl>${rows.map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join("")}</dl>
      ${missing.length ? `<p class="ai-assistant-lead-missing">Missing: ${escapeHtml(missing.join(", "))}</p>` : ""}
      ${!canManageRequests() ? `<p class="ai-assistant-lead-missing">Only an owner or project manager can create leads.</p>` : ""}
      <button class="primary" type="button" data-ai-create-lead ${canCreate ? "" : "disabled"}>Create Lead</button>
    </section>
  `;
}

function aiAssistantWidget() {
  if (!state.session || !internalRoles.includes(state.profile?.role)) return "";

  const messages = state.aiAssistantMessages || [];
  const body = messages.length
    ? messages.map((message) => `
      <div class="ai-assistant-message ${message.role === "user" ? "user" : "assistant"}">
        <span class="ai-assistant-message-role">${message.role === "user" ? "You" : "AI Assistant"}</span>
        ${message.role === "user" ? `<p>${escapeHtml(message.content).replaceAll("\n", "<br />")}</p>` : aiAssistantResponseMarkup(message.content)}
      </div>
    `).join("")
    : `<p class="ai-assistant-empty">Ask about a client question, draft a reply, generate a proposal, or review dashboard data.</p>`;

  return `
    ${state.aiAssistantOpen ? `
      <aside class="ai-assistant-panel ${state.aiAssistantExpanded ? "is-expanded" : ""}" aria-label="AI Assistant">
        <header class="ai-assistant-header">
          <div>
            <strong>AI Assistant</strong>
            <span>Drafts only — review before sending</span>
          </div>
          <div class="ai-assistant-header-actions">
            <button class="ai-assistant-expand" type="button" data-ai-assistant-expand aria-label="${state.aiAssistantExpanded ? "Restore AI Assistant size" : "Enlarge AI Assistant"}" title="${state.aiAssistantExpanded ? "Restore size" : "Enlarge"}">${state.aiAssistantExpanded ? "⤡" : "⤢"}</button>
            <button class="ai-assistant-close" type="button" data-ai-assistant-close aria-label="Close AI Assistant">×</button>
          </div>
        </header>
        <div class="ai-assistant-messages" data-ai-assistant-messages aria-live="polite">
          ${body}
          ${state.aiAssistantLoading ? `<div class="ai-assistant-message assistant"><span class="ai-assistant-message-role">AI Assistant</span><p class="ai-assistant-thinking">Thinking…</p></div>` : ""}
          ${state.aiAssistantLeadDraft ? aiAssistantLeadDraftMarkup(state.aiAssistantLeadDraft, state.aiAssistantLeadDraftMissing) : ""}
        </div>
        <form class="ai-assistant-form" data-ai-assistant-form>
          <label class="sr-only" for="aiAssistantPrompt">Ask the AI Assistant</label>
          <textarea id="aiAssistantPrompt" rows="3" placeholder="Ask a question or request a draft…" ${state.aiAssistantLoading ? "disabled" : ""}>${escapeHtml(state.aiAssistantDraft || "")}</textarea>
          <button class="primary" type="submit" ${state.aiAssistantLoading ? "disabled" : ""}>${state.aiAssistantLoading ? "Working…" : "Ask Assistant"}</button>
        </form>
      </aside>
    ` : ""}
    <button class="ai-assistant-launcher" type="button" data-ai-assistant-toggle aria-expanded="${state.aiAssistantOpen ? "true" : "false"}">
      <span class="ai-assistant-launcher-icon" aria-hidden="true">✦</span>
      <span>AI Assistant</span>
    </button>
  `;
}

function attachAiAssistantEvents() {
  document.querySelector("[data-ai-assistant-toggle]")?.addEventListener("click", () => {
    state.aiAssistantOpen = !state.aiAssistantOpen;
    render();
  });

  document.querySelector("[data-ai-assistant-close]")?.addEventListener("click", () => {
    state.aiAssistantOpen = false;
    state.aiAssistantSessionId += 1;
    state.aiAssistantDraft = "";
    state.aiAssistantMessages = [];
    state.aiAssistantLeadDraft = null;
    state.aiAssistantLeadDraftMissing = [];
    state.aiAssistantLoading = false;
    render();
  });

  document.querySelector("[data-ai-assistant-expand]")?.addEventListener("click", () => {
    state.aiAssistantExpanded = !state.aiAssistantExpanded;
    render();
  });

  const form = document.querySelector("[data-ai-assistant-form]");
  if (!form) return;
  const prompt = form.querySelector("textarea");
  prompt?.addEventListener("input", () => {
    state.aiAssistantDraft = prompt.value;
  });
  if (prompt && !state.aiAssistantLoading) prompt.focus();

  const createLeadButton = document.querySelector("[data-ai-create-lead]");
  createLeadButton?.addEventListener("click", async () => {
    const draft = state.aiAssistantLeadDraft;
    if (!draft || !canManageRequests() || state.aiAssistantLeadDraftMissing.length) return;
    await withActionLock("ai-create-lead", createLeadButton, async () => {
      try {
        const createdClient = await createClient({
          name: draft.organizationName,
          contactName: draft.contactName,
          email: draft.contactEmail,
          billingEmail: draft.invoiceEmail || draft.contactEmail,
          status: "unsigned"
        });
        const createdRequest = await createRequest({
          clientId: createdClient.id,
          title: draft.title,
          description: draft.description,
          serviceType: draft.serviceType,
          dueDate: "",
          ownerId: state.profile.id,
          status: "new"
        });
        await createMessage(
          createdRequest.id,
          state.profile.id,
          serviceVersionMessage({ versionLabel: "Services v1", services: draft.serviceType }),
          { notify: false }
        );
        state.aiAssistantLeadDraft = null;
        state.aiAssistantLeadDraftMissing = [];
        state.aiAssistantMessages = [
          ...(state.aiAssistantMessages || []),
          { role: "assistant", content: `Lead created for ${draft.organizationName}. It is now in Lead Management as a new lead.` }
        ];
        await loadPortalData();
        showToast("Lead created from the email.");
        render();
      } catch (error) {
        showAppError(error, "Create lead from AI Assistant");
      }
    });
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = String(prompt?.value || "").trim();
    if (!text || state.aiAssistantLoading) return;
    state.aiAssistantDraft = "";
    state.aiAssistantLeadDraft = null;
    state.aiAssistantLeadDraftMissing = [];

    state.aiAssistantMessages = [
      ...(state.aiAssistantMessages || []),
      { role: "user", content: text }
    ];
    const sessionId = state.aiAssistantSessionId;
    state.aiAssistantLoading = true;
    render();

    try {
      const response = await askAiAssistant({
        messages: state.aiAssistantMessages,
        context: aiAssistantContext()
      });
      if (sessionId !== state.aiAssistantSessionId) return;
      state.aiAssistantMessages = [
        ...state.aiAssistantMessages,
        { role: "assistant", content: response.message || "I could not generate a response." }
      ];
      state.aiAssistantLeadDraft = response.leadDraft || null;
      state.aiAssistantLeadDraftMissing = response.missingLeadFields || [];
    } catch (error) {
      if (sessionId !== state.aiAssistantSessionId) return;
      state.aiAssistantMessages = [
        ...state.aiAssistantMessages,
        { role: "assistant", content: friendlyErrorMessage(error) }
      ];
      state.aiAssistantLeadDraft = null;
      state.aiAssistantLeadDraftMissing = [];
    } finally {
      if (sessionId !== state.aiAssistantSessionId) return;
      state.aiAssistantLoading = false;
      render();
    }
  });
}

function render() {
  captureUnsavedFormDrafts();
  const previousWindowScroll = window.scrollY;
  const previousPreviewScroll = document.querySelector("[data-proposal-preview-document]")?.scrollTop || 0;
  const previousViewerScroll = document.querySelector("[data-proposal-viewer-document]")?.scrollTop || 0;
  const previousAssistantMessages = document.querySelector("[data-ai-assistant-messages]");
  const previousAssistantScroll = previousAssistantMessages?.scrollTop || 0;
  const previousAssistantAtBottom = previousAssistantMessages
    ? previousAssistantMessages.scrollHeight - previousAssistantMessages.clientHeight - previousAssistantMessages.scrollTop < 24
    : false;

  if (state.loading) {
    root.innerHTML = `<main class="signin-shell"><section class="signin-card">${brandLogo("signin")}<p class="helper center-text">Loading ${APP_NAME}...</p></section>${toastHtml()}</main>`;
    return;
  }

  if (state.publicSignatureToken) {
    renderPublicSignature();
    return;
  }

  if (!state.session) {
    if (state.authView === "reset-password") {
      renderResetPassword();
    } else if (state.authView === "forgot-password") {
      renderForgotPassword();
    } else {
      renderSignIn();
    }
    return;
  }

  if (state.authView === "reset-password") {
    renderResetPassword();
    return;
  }

  if (state.clientPortalDisabled) {
    root.innerHTML = renderClientPortalDisabled();
    attachEvents();
    return;
  }

  if (state.loadError) {
    root.innerHTML = `
      <main class="signin-shell">
        <section class="signin-card">
          ${brandLogo("signin")}
          <h1>Unable to Load Account</h1>
          <p class="helper">${escapeHtml(state.loadError)}</p>
          <p class="helper">Your sign-in session is still active. Please retry, or sign out and sign in again if the issue continues.</p>
          <div class="signin-actions">
            <button class="primary" type="button" data-action="retry-load">Retry</button>
            <button class="secondary" type="button" data-action="logout">Sign Out</button>
          </div>
        </section>
        ${toastHtml()}
      </main>
    `;
    attachEvents();
    return;
  }

  if (state.profile?.must_change_password && state.page !== defaultPage()) state.page = defaultPage();
  if (!pageIsAllowed(state.page)) state.page = defaultPage();

  const pageHtml = {
    messages: messagesPage,
    dashboard: dashboardPage,
    documents: signatureDocumentsPage,
    history: historyPage,
    request: clientRequestPage,
    account: accountPage,
    "admin-dashboard": adminDashboardPage,
    "admin-clients": adminClientsPage,
    "admin-client-detail": adminClientDetailPage,
    "admin-requests": adminRequestsPage,
    "admin-request-detail": adminRequestDetailPage,
    "admin-messages": adminMessagesPage,
    "admin-documents": proposalDocumentsPage,
    "admin-mnda": mndaDocumentsPage,
    "admin-team": adminTeamPage,
    "admin-settings": adminSettingsPage
  }[state.page]();

  root.innerHTML = `${navHtml()}<main>${pageHtml}</main>${toastHtml()}${proposalViewerModal()}${aiAssistantWidget()}`;
  attachEvents();
  attachAiAssistantEvents();
  keepActiveNavVisible();
  window.requestAnimationFrame(() => {
    window.scrollTo({ top: previousWindowScroll, behavior: "auto" });
    const preview = document.querySelector("[data-proposal-preview-document]");
    if (preview) preview.scrollTop = previousPreviewScroll;
    const viewer = document.querySelector("[data-proposal-viewer-document]");
    if (viewer) viewer.scrollTop = previousViewerScroll;
    const assistantMessages = document.querySelector("[data-ai-assistant-messages]");
    if (assistantMessages) {
      assistantMessages.scrollTop = previousAssistantAtBottom
        ? assistantMessages.scrollHeight
        : previousAssistantScroll;
    }
  });
}

function keepActiveNavVisible() {
  const activeTab = document.querySelector(".nav button.active");
  if (!activeTab) return;
  window.requestAnimationFrame(() => {
    activeTab.scrollIntoView({ block: "nearest", inline: "center" });
  });
}

function attachPublicSignatureEvents() {
  document.querySelectorAll("[data-proposal-page]").forEach((button) => {
    button.addEventListener("click", () => {
      const nextPage = button.dataset.proposalPage;
      if (!nextPage || nextPage === state.publicProposalPage) return;
      state.publicProposalPage = nextPage;
      renderPublicSignature();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });

  const form = document.getElementById("publicSignatureForm");
  document.querySelector("[data-download-signed-pdf]")?.addEventListener("click", () => {
    window.print();
  });

  if (!form) return;

  const savePublicSignatureDraft = () => {
    const values = Object.fromEntries(new FormData(form));
    state.publicSignatureDraft = {
      ...state.publicSignatureDraft,
      typedSignature: String(values.typedSignature || ""),
      signerName: String(values.signerName || ""),
      signerTitle: String(values.signerTitle || ""),
      signatureDate: String(values.signatureDate || "")
    };
  };
  form.addEventListener("input", savePublicSignatureDraft);
  form.addEventListener("change", savePublicSignatureDraft);
  form.addEventListener("focusout", savePublicSignatureDraft);

  const signatureModeButtons = form.querySelectorAll("[data-signature-mode-button]");
  const signatureModePanels = form.querySelectorAll("[data-signature-mode]");
  signatureModeButtons.forEach((button) => {
    button.addEventListener("click", () => {
      const mode = button.dataset.signatureModeButton;
      state.publicSignatureDraft = { ...state.publicSignatureDraft, signatureMode: mode };
      signatureModeButtons.forEach((item) => item.classList.toggle("active", item === button));
      signatureModePanels.forEach((panel) => {
        panel.hidden = panel.dataset.signatureMode !== mode;
      });
      const typedInput = form.querySelector("[name='typedSignature']");
      if (typedInput) typedInput.required = mode === "typing";
    });
  });

  const canvas = form.querySelector("[data-signature-canvas]");
  const signatureImageInput = form.querySelector("[name='signatureImage']");
  if (canvas && signatureImageInput) {
    const context = canvas.getContext("2d");
    context.lineCap = "round";
    context.lineJoin = "round";
    context.lineWidth = 3;
    context.strokeStyle = "#171b22";
    let drawing = false;
    let hasDrawing = false;
    const draftKey = `request-management-signature-draft:${state.publicSignatureToken || "unknown"}`;
    const persistDrawing = () => {
      const image = hasDrawing ? canvas.toDataURL("image/png") : "";
      signatureImageInput.value = image;
      state.publicSignatureDraft = { ...state.publicSignatureDraft, signatureImage: image };
      try {
        if (image) sessionStorage.setItem(draftKey, image);
        else sessionStorage.removeItem(draftKey);
      } catch {
        // Some privacy modes disable sessionStorage; the hidden field still preserves the draft.
      }
    };
    try {
      const savedImage = sessionStorage.getItem(draftKey) || signatureImageInput.value;
      if (savedImage) {
        const image = new Image();
        image.onload = () => {
          context.clearRect(0, 0, canvas.width, canvas.height);
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          hasDrawing = true;
          signatureImageInput.value = savedImage;
          state.publicSignatureDraft = { ...state.publicSignatureDraft, signatureImage: savedImage };
        };
        image.src = savedImage;
      }
    } catch {
      // Some privacy modes disable sessionStorage; start with a blank canvas.
    }
    const pointFromEvent = (event) => {
      const rect = canvas.getBoundingClientRect();
      return {
        x: (event.clientX - rect.left) * (canvas.width / rect.width),
        y: (event.clientY - rect.top) * (canvas.height / rect.height)
      };
    };
    canvas.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      drawing = true;
      hasDrawing = true;
      canvas.setPointerCapture(event.pointerId);
      const point = pointFromEvent(event);
      context.beginPath();
      context.moveTo(point.x, point.y);
    });
    canvas.addEventListener("pointermove", (event) => {
      if (!drawing) return;
      event.preventDefault();
      const point = pointFromEvent(event);
      context.lineTo(point.x, point.y);
      context.stroke();
    });
    const finishDrawing = () => {
      if (!drawing) return;
      drawing = false;
      persistDrawing();
    };
    canvas.addEventListener("pointerup", finishDrawing);
    canvas.addEventListener("pointercancel", finishDrawing);
    form.querySelector("[data-clear-signature]")?.addEventListener("click", () => {
      context.clearRect(0, 0, canvas.width, canvas.height);
      hasDrawing = false;
      persistDrawing();
    });
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    await withActionLock("public-signature", event.currentTarget, async () => {
      try {
        await signSignatureRecipient(state.publicSignatureToken, {
          typedSignature: values.typedSignature,
          signatureImage: values.signatureImage,
          signerName: values.signerName,
          signerTitle: values.signerTitle,
          signatureDate: values.signatureDate
        });
        state.publicSignature = await loadSignatureByToken(state.publicSignatureToken);
        clearPublicSignatureDraft();
        showToast("Proposal signed.");
        renderPublicSignature();
      } catch (error) {
        showAppError(error, "Sign agreement");
      }
    });
  });
}

function attachEvents() {
  attachUploadedWordPreviews();

  document.querySelectorAll("[data-action='logout']").forEach((button) => {
    button.addEventListener("click", handleLogout);
  });

  document.querySelectorAll("[data-action='show-password-change']").forEach((button) => {
    button.addEventListener("click", () => {
      state.showPasswordForm = true;
      render();
    });
  });

  document.querySelectorAll("[data-action='cancel-password-change']").forEach((button) => {
    button.addEventListener("click", () => {
      state.showPasswordForm = false;
      render();
    });
  });

  attachPasswordToggles();

  document.querySelectorAll("[data-show-client-form]").forEach((button) => {
    button.addEventListener("click", () => {
      state.clientFormOpen = true;
      render();
      document.getElementById("clientForm")?.querySelector("input")?.focus();
    });
  });

  document.querySelectorAll("[data-show-request-form]").forEach((button) => {
    button.addEventListener("click", () => {
      state.requestFormOpen = true;
      render();
      document.getElementById("requestForm")?.querySelector("input")?.focus();
    });
  });

  document.querySelectorAll("[data-show-proposal-form]").forEach((button) => {
    button.addEventListener("click", () => {
      state.proposalFormOpen = true;
      state.signatureDocumentKind = ["mnda", "uploaded", "uploaded-mnda"].includes(button.dataset.showProposalForm)
        ? button.dataset.showProposalForm
        : "proposal";
      state.signatureDraft = state.signatureDocumentKind === "mnda"
        ? { documentKind: "mnda", title: "Mutual Confidentiality and Non-Disclosure Agreement", proposalGenerated: false }
        : state.signatureDocumentKind === "uploaded-mnda"
          ? { documentKind: "uploaded-mnda", title: "Uploaded Mutual Confidentiality and Non-Disclosure Agreement", proposalGenerated: false }
          : state.signatureDocumentKind === "uploaded"
            ? { documentKind: "uploaded", title: "Uploaded Accessibility Services Proposal", proposalGenerated: false }
          : {};
      render();
      document.querySelector("[data-signature-client-select]")?.focus();
    });
  });


  document.querySelectorAll("[data-cancel-proposal-form]").forEach((button) => {
    button.addEventListener("click", () => {
      state.proposalFormOpen = false;
      clearSignatureDraft();
      render();
    });
  });

  document.querySelectorAll("[data-show-team-form]").forEach((button) => {
    button.addEventListener("click", () => {
      state.teamFormOpen = true;
      render();
      document.getElementById("teamForm")?.querySelector("input")?.focus();
    });
  });

  document.querySelectorAll("[data-action='toggle-services']").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const dropdown = button.closest("[data-service-dropdown]");
      const menu = dropdown?.querySelector("[data-service-menu]");
      if (menu) {
        menu.hidden = !menu.hidden;
        button.setAttribute("aria-expanded", String(!menu.hidden));
      }
    });
  });

  document.querySelectorAll("[data-action='close-services']").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const dropdown = button.closest("[data-service-dropdown]");
      const menu = dropdown?.querySelector("[data-service-menu]");
      const toggle = dropdown?.querySelector("[data-action='toggle-services']");
      if (menu) {
        menu.hidden = true;
        toggle?.setAttribute("aria-expanded", "false");
      }
    });
  });

  document.querySelectorAll("[data-service-dropdown] input[name='services']").forEach((checkbox) => {
    checkbox.addEventListener("change", () => {
      const dropdown = checkbox.closest("[data-service-dropdown]");
      const summary = dropdown?.querySelector("[data-service-summary]");
      const selected = Array.from(dropdown?.querySelectorAll("input[name='services']:checked") || []).map((input) => input.value);
      if (summary) summary.textContent = selected.length ? selected.join(", ") : "Select Services";
    });
  });

  document.querySelectorAll("[data-action='toggle-assignments']").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const dropdown = button.closest("[data-assignment-dropdown]");
      const menu = dropdown?.querySelector("[data-assignment-menu]");
      if (menu) {
        menu.hidden = !menu.hidden;
        button.setAttribute("aria-expanded", String(!menu.hidden));
      }
    });
  });

  document.querySelectorAll("[data-action='close-assignments']").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const dropdown = button.closest("[data-assignment-dropdown]");
      const menu = dropdown?.querySelector("[data-assignment-menu]");
      const toggle = dropdown?.querySelector("[data-action='toggle-assignments']");
      if (menu) {
        menu.hidden = true;
        toggle?.setAttribute("aria-expanded", "false");
      }
    });
  });

  document.querySelectorAll("[data-assignment-dropdown] input[name='assignedProfileIds']").forEach((checkbox) => {
    checkbox.addEventListener("change", () => {
      const dropdown = checkbox.closest("[data-assignment-dropdown]");
      const summary = dropdown?.querySelector("[data-assignment-summary]");
      const selected = Array.from(dropdown?.querySelectorAll("input[name='assignedProfileIds']:checked") || [])
        .map((input) => input.dataset.assignmentName || input.value);
      if (summary) summary.textContent = selected.length ? selected.join(", ") : "Select Team Members";
    });
  });

  document.querySelectorAll("[data-action='toggle-cc-contacts']").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const dropdown = button.closest("[data-cc-dropdown]");
      const menu = dropdown?.querySelector("[data-cc-menu]");
      if (menu) {
        menu.hidden = !menu.hidden;
        button.setAttribute("aria-expanded", String(!menu.hidden));
      }
    });
  });

  document.querySelectorAll("[data-action='close-cc-contacts']").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const dropdown = button.closest("[data-cc-dropdown]");
      const menu = dropdown?.querySelector("[data-cc-menu]");
      const toggle = dropdown?.querySelector("[data-action='toggle-cc-contacts']");
      if (menu) {
        menu.hidden = true;
        toggle?.setAttribute("aria-expanded", "false");
      }
    });
  });

  document.querySelectorAll("[data-cc-dropdown] input[name='ccContactEmails']").forEach((checkbox) => {
    checkbox.addEventListener("change", () => {
      const dropdown = checkbox.closest("[data-cc-dropdown]");
      const summary = dropdown?.querySelector("[data-cc-summary]");
      const selected = Array.from(dropdown?.querySelectorAll("input[name='ccContactEmails']:checked") || [])
        .map((input) => input.dataset.ccName || input.value);
      if (summary) summary.textContent = selected.length ? selected.join(", ") : "Select CC Contacts";
    });
  });

  document.removeEventListener("click", closeServiceDropdownsOnOutsideClick);
  document.addEventListener("click", closeServiceDropdownsOnOutsideClick);

  document.querySelectorAll("[data-action='retry-load']").forEach((button) => {
    button.addEventListener("click", async () => {
      const generation = ++loadGeneration;
      state.loading = true;
      state.loadError = "";
      render();
      try {
        await withTimeout(loadPortalData(), "Account data loading");
        await restorePageAfterPortalLoad({ fallbackToCurrent: true });
      } catch (error) {
        await returnToSignInAfterLoadFailure(error, "Retry account loading");
        return;
      } finally {
        if (generation !== loadGeneration) return;
        state.loading = false;
        render();
      }
    });
  });

  document.querySelectorAll("[data-page]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (["admin-documents", "admin-mnda"].includes(button.dataset.page)
        && button.dataset.page !== state.page) {
        state.proposalFormOpen = false;
        clearSignatureDraft();
      }
      await goToPage(button.dataset.page);
    });
  });

  document.querySelectorAll("[data-open-request]").forEach((row) => {
    row.addEventListener("click", async () => {
      await goToPage("admin-request-detail", { requestId: row.dataset.openRequest });
    });
  });

  document.querySelectorAll("[data-open-client]").forEach((row) => {
    row.addEventListener("click", async (event) => {
      if (event.target.closest("button, a")) return;
      await goToPage("admin-client-detail", { clientId: row.dataset.openClient });
    });
  });

  document.querySelectorAll("[data-admin-message-request]").forEach((button) => {
    button.addEventListener("click", async () => {
      await goToPage("admin-messages", { requestId: button.dataset.adminMessageRequest });
    });
  });

  document.querySelectorAll("[data-open-request-messages]").forEach((button) => {
    button.addEventListener("click", async () => {
      await goToPage("admin-messages", { requestId: button.dataset.openRequestMessages });
    });
  });

  document.querySelectorAll("[data-client-message-request]").forEach((button) => {
    button.addEventListener("click", async () => {
      await goToPage("messages", { requestId: button.dataset.clientMessageRequest });
    });
  });

  document.querySelectorAll("[data-client-message-request-select]").forEach((select) => {
    select.addEventListener("change", async () => {
      await goToPage("messages", { requestId: select.value });
    });
  });

  document.querySelectorAll("[data-client-open-request]").forEach((card) => {
    card.addEventListener("click", async (event) => {
      if (event.target.closest("form, button, input, textarea, select, a")) return;
      await goToPage("request", { requestId: card.dataset.clientOpenRequest });
    });
  });

  document.querySelectorAll("[data-select-signature-document]").forEach((button) => {
    button.addEventListener("click", () => {
      state.selectedSignatureDocumentId = state.selectedSignatureDocumentId === button.dataset.selectSignatureDocument
        ? null
        : button.dataset.selectSignatureDocument;
      render();
    });
  });

  document.querySelectorAll("[data-select-sent-proposal]").forEach((button) => {
    button.addEventListener("click", () => {
      state.selectedSignatureDocumentId = button.dataset.selectSentProposal;
      state.proposalViewer = { documentId: button.dataset.selectSentProposal };
      render();
    });
  });

  document.querySelectorAll("[data-open-proposal-view]").forEach((button) => {
    button.addEventListener("click", () => {
      const value = button.dataset.openProposalView;
      state.proposalViewer = value === "draft" ? "draft" : { documentId: value };
      render();
    });
  });

  document.querySelectorAll("[data-print-agreement]").forEach((button) => {
    button.addEventListener("click", () => {
      const value = button.dataset.printAgreement;
      const isDraft = value === "draft";
      const proposalDocument = isDraft
        ? null
        : state.signatureDocuments.find((document) => document.id === value);
      if (!isDraft && !proposalDocument) return;

      const details = isDraft
        ? state.signatureDraft || {}
        : parseAgreementDetailsFromSnapshot(proposalDocument.agreement || {}, { document: proposalDocument });
      const title = isDraft
        ? (signatureDocumentKind(details) === "mnda" ? "Mutual Confidentiality and Non-Disclosure Agreement" : "Accessibility Services Agreement")
        : (proposalDocument.title || "Accessibility Services Agreement");
      printAgreementDocument(details, title);
    });
  });

  document.querySelectorAll("[data-close-proposal-view]").forEach((button) => {
    button.addEventListener("click", () => {
      state.proposalViewer = null;
      render();
    });
  });

  document.querySelectorAll("[data-edit-proposal]").forEach((button) => {
    button.addEventListener("click", () => {
      const documentToEdit = state.signatureDocuments.find((document) => document.id === button.dataset.editProposal);
      const request = state.requests.find((item) => item.id === documentToEdit?.request_id);
      if (!documentToEdit || !request) return;
      const details = parseAgreementDetailsFromSnapshot(documentToEdit.agreement || {}, { document: documentToEdit });
      state.signatureDraft = {
        ...details,
        documentKind: signatureDocumentKind(details),
        includeMnda: false,
        title: documentToEdit.title || "Accessibility Services Proposal",
        clientId: request.client_id,
        requestId: request.id,
        documentPurpose: "signature",
        proposalGenerated: true,
        proposalMessages: [],
        uploadedFileRecord: ["uploaded", "uploaded-mnda"].includes(signatureDocumentKind(details))
          ? {
              bucketName: documentToEdit.bucket_name,
              storagePath: documentToEdit.storage_path,
              fileName: documentToEdit.file_name || details.uploadedFileName || documentToEdit.title,
              mimeType: documentToEdit.mime_type || details.uploadedFileMimeType || "application/octet-stream",
              fileSize: Number(documentToEdit.file_size || details.uploadedFileSize || 0),
              documentKind: signatureDocumentKind(details),
              previewUrl: documentToEdit.document_url || details.uploadedFileUrl || ""
            }
          : null,
        recipients: (documentToEdit.recipients || []).map((recipient, index) => ({
          name: recipient.name || "",
          email: recipient.email || "",
          role: index === 0 ? "signer" : "viewer"
        }))
      };
      state.signatureDocumentKind = signatureDocumentKind(details);
      state.signatureClientSelection = request.client_id;
      state.proposalFormOpen = true;
      state.proposalViewer = null;
      state.page = signatureDocumentKind(details) === "mnda" ? "admin-mnda" : "admin-documents";
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });

  document.querySelector("[data-proposal-viewer-backdrop]")?.addEventListener("click", (event) => {
    if (event.target !== event.currentTarget) return;
    state.proposalViewer = null;
    render();
  });

  document.querySelectorAll("[data-open-active-messages]").forEach((button) => {
    button.addEventListener("click", async () => {
      await goToPage("messages", { requestId: state.activeRequest?.id });
    });
  });

  document.querySelectorAll("[data-open-active-request]").forEach((button) => {
    button.addEventListener("click", async () => {
      await goToPage("request", { requestId: state.activeRequest?.id });
    });
  });

  document.querySelectorAll("[data-jump]").forEach((link) => {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      goToPage(link.dataset.jump);
    });
  });

  const signatureClientSelect = document.querySelector("[data-signature-client-select]");
  if (signatureClientSelect) {
    signatureClientSelect.addEventListener("change", (event) => {
      const form = event.currentTarget.closest("form");
      if (form) signatureDraftFromForm(form);
      state.signatureClientSelection = event.currentTarget.value;
      state.signatureDraft = {
        ...state.signatureDraft,
        clientId: state.signatureClientSelection,
        requestId: "",
        proposalGenerated: false,
        agreementPrompt: "",
        proposalComposerDraft: "",
        proposalMessages: [],
        recipients: [{ name: "", email: "", role: "signer" }]
      };
      render();
    });
  }

  const signatureRequestSelect = document.querySelector("[data-signature-request-select]");
  if (signatureRequestSelect) {
    signatureRequestSelect.addEventListener("change", (event) => {
      const form = event.currentTarget.closest("form");
      if (form) signatureDraftFromForm(form);
      state.activeRequest = state.requests.find((request) => request.id === event.currentTarget.value) || state.activeRequest;
      state.signatureClientSelection = state.activeRequest?.client_id || state.signatureClientSelection;
      if (event.currentTarget.value) {
        state.signatureDraft = {
          ...state.signatureDraft,
          ...(state.signatureDocumentKind === "mnda"
            ? mndaDefaultsForRequest(state.activeRequest)
            : agreementDefaultsForRequest(state.activeRequest)),
          documentKind: state.signatureDocumentKind,
          title: state.signatureDocumentKind === "mnda" ? "Mutual Confidentiality and Non-Disclosure Agreement" : "Accessibility Services Proposal",
          proposalGenerated: state.signatureDocumentKind === "mnda",
          agreementPrompt: "",
          proposalComposerDraft: "",
          proposalMessages: []
        };
        setSignatureDraftRecipientsForRequest(state.activeRequest);
      }
      render();
    });
  }

  document.querySelectorAll("[data-remove-signature-recipient]").forEach((button) => {
    button.addEventListener("click", () => {
      const form = button.closest("form");
      const row = button.closest(".signature-recipient-row");
      row?.remove();
      if (form) signatureDraftFromForm(form);
    });
  });

  document.querySelectorAll("[data-add-signature-recipient]").forEach((button) => {
    button.addEventListener("click", () => {
      const form = button.closest("form");
      if (form) signatureDraftFromForm(form);
      state.signatureDraft = {
        ...state.signatureDraft,
        recipients: [
          ...(state.signatureDraft?.recipients || []),
          { name: "", email: "", role: "viewer" }
        ]
      };
      render();
    });
  });

  const signatureDocumentForm = document.getElementById("signatureDocumentForm");
  const syncInlineProposalField = (inlineField, form = signatureDocumentForm) => {
    const fieldName = inlineField?.dataset?.proposalInlineEdit;
    if (!fieldName) return;
    const value = inlineField.innerText || "";
    const formField = form?.querySelector(`[name="${fieldName}"]`);
    if (formField) formField.value = value;
    state.signatureDraft = { ...state.signatureDraft, [fieldName]: value };
    document.querySelectorAll(`[data-proposal-inline-edit="${fieldName}"]`).forEach((element) => {
      if (element !== inlineField && element.innerText !== value) element.innerText = value;
    });
  };
  if (signatureDocumentForm) {
    signatureDocumentForm.querySelector("[data-send-proposal-message]")?.addEventListener("click", () => {
      const formData = new FormData(signatureDocumentForm);
      const request = state.requests.find((item) => item.id === formData.get("requestId"));
      const notes = String(formData.get("proposalPrompt") || "").trim();
      const generated = parseAgreementNotes(notes, request);
      if (!generated || !notes) {
        showToast("Add the proposal details first.");
        return;
      }
      signatureDraftFromForm(signatureDocumentForm);
      const updatedDetails = mergeProposalMessage(state.signatureDraft, generated, notes, request);
      const previousMessages = Array.isArray(state.signatureDraft?.proposalMessages) ? state.signatureDraft.proposalMessages : [];
      state.signatureDraft = {
        ...state.signatureDraft,
        title: "Accessibility Services Proposal",
        documentPurpose: "signature",
        agreementPrompt: notes,
        proposalComposerDraft: "",
        proposalGenerated: true,
        ...updatedDetails,
        proposalMessages: [
          ...previousMessages,
          { role: "user", text: notes },
          { role: "assistant", text: "I updated the proposal preview with those details. Review the document and use Edit preview for any final changes." }
        ],
        recipients: state.signatureDraft?.recipients?.length
          ? state.signatureDraft.recipients
          : signatureRecipientDefaults(request)
      };
      render();
      showToast(state.signatureDraft.proposalMessages.length > 2 ? "Proposal updated." : "Proposal preview generated.");
    });

    signatureDocumentForm.addEventListener("input", (event) => {
      const inlineField = event.target?.closest?.("[data-proposal-inline-edit]");
      if (inlineField) {
        syncInlineProposalField(inlineField);
        return;
      }
      signatureDraftFromForm(signatureDocumentForm);
    });
    signatureDocumentForm.addEventListener("change", (event) => {
      if (event.target?.type === "file") {
        const file = event.target.files?.[0];
        if (!file) return;
        const extension = String(file.name || "").toLowerCase().split(".").pop();
        if (!["doc", "docx"].includes(extension)) {
          showToast("Upload a Microsoft Word document (.doc or .docx).");
          event.target.value = "";
          return;
        }
        if (file.size > 25 * 1024 * 1024) {
          showToast("The Word document must be 25 MB or smaller.");
          event.target.value = "";
          return;
        }
        signatureDraftFromForm(signatureDocumentForm);
        const uploadedDocumentKind = ["uploaded", "uploaded-mnda"].includes(signatureDocumentKind(state.signatureDraft))
          ? signatureDocumentKind(state.signatureDraft)
          : "uploaded";
        if (state.signatureDraft?.uploadedFileUrl?.startsWith?.("blob:")) {
          URL.revokeObjectURL(state.signatureDraft.uploadedFileUrl);
        }
        const uploadedTitle = uploadedDocumentKind === "uploaded-mnda"
          ? "Uploaded Mutual Confidentiality and Non-Disclosure Agreement"
          : "Uploaded Accessibility Services Proposal";
        state.signatureDraft = {
          ...state.signatureDraft,
          documentKind: uploadedDocumentKind,
          title: file.name.replace(/\.(?:docx?|DOCX?)$/i, "") || uploadedTitle,
          uploadedFile: file,
          uploadedFileName: file.name,
          uploadedFileMimeType: file.type || "application/octet-stream",
          uploadedFileSize: file.size,
          uploadedFileUrl: URL.createObjectURL(file),
          uploadedFileRecord: null,
          proposalGenerated: true,
          proposalMessages: []
        };
        const titleInput = signatureDocumentForm.querySelector("[name='title']");
        if (titleInput) titleInput.value = state.signatureDraft.title;
        render();
        return;
      }
      signatureDraftFromForm(signatureDocumentForm);
    });
    signatureDocumentForm.addEventListener("focusout", () => {
      signatureDraftFromForm(signatureDocumentForm);
    });
    signatureDocumentForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      signatureDraftFromForm(form);
      const formData = new FormData(form);
      const request = state.requests.find((item) => item.id === formData.get("requestId"));
      const uploadedDocumentKind = signatureDocumentKind(state.signatureDraft);
      const isUploadedDocument = ["uploaded", "uploaded-mnda"].includes(uploadedDocumentKind);
      const uploadedFile = state.signatureDraft?.uploadedFile || null;
      const names = formData.getAll("recipientName").map(String);
      const emails = formData.getAll("recipientEmail").map(String);
      const requiresSignature = formData.get("documentPurpose") !== "view";
      const recipients = emails.map((email, index) => ({
        name: names[index],
        email,
        role: requiresSignature && index === 0 ? "signer" : "viewer"
      })).filter((recipient) => recipient.name && recipient.email);

      if (!request) {
        showToast("Select a request.");
        return;
      }
      if (!state.signatureDraft?.proposalGenerated) {
        showToast(isUploadedDocument
          ? `Choose a Word ${uploadedDocumentKind === "uploaded-mnda" ? "MNDA" : "proposal"} before sending.`
          : "Generate the proposal preview before sending.");
        return;
      }
      if (isUploadedDocument && !uploadedFile && !state.signatureDraft?.uploadedFileRecord) {
        showToast(`Choose a Word ${uploadedDocumentKind === "uploaded-mnda" ? "MNDA" : "proposal"} before sending.`);
        return;
      }
      if (!recipients.length) {
        showToast("Add at least one recipient.");
        return;
      }

      await withActionLock("signature-document-form", form, async () => {
        try {
          let uploadedFileRecord = null;
          if (isUploadedDocument) {
            uploadedFileRecord = uploadedFile
              ? await uploadSignatureDocumentFile({
                  request,
                  file: uploadedFile,
                  documentKind: uploadedDocumentKind
                })
              : state.signatureDraft?.uploadedFileRecord || null;
          }
          const agreementDetails = {
            ...agreementDetailsFromFormData(formData, request),
            ...(uploadedFileRecord ? {
              documentKind: uploadedDocumentKind,
              kind: uploadedDocumentKind === "uploaded-mnda" ? "uploaded_mnda_v1" : "uploaded_document_v1",
              uploadedFileName: uploadedFileRecord.fileName,
              uploadedFileMimeType: uploadedFileRecord.mimeType,
              uploadedFileSize: uploadedFileRecord.fileSize,
              uploadedFileUrl: uploadedFileRecord.previewUrl || ""
            } : {})
          };
          const createdDocument = await createSignatureDocument({
            request,
            profile: state.profile,
            title: formData.get("title") || "Accessibility Services Proposal",
            agreementText: JSON.stringify(agreementDetails),
            uploadedFile: uploadedFileRecord,
            recipients,
            requiresSignature
          });
          state.signatureDocuments = await loadSignatureDocuments();
          state.messagesByRequest[request.id] = await loadMessages(request.id);
          if (state.activeRequest?.id === request.id) state.messages = state.messagesByRequest[request.id];
          state.proposalFormOpen = false;
          clearSignatureDraft();
          form.reset();
          const failedEmail = (createdDocument.email_results || []).find((result) => result && result.sent === false);
          const messageWarning = createdDocument.message_result?.created === false ? " Message entry was not created." : "";
          const documentLabel = uploadedDocumentKind === "uploaded-mnda"
            ? "Uploaded MNDA"
            : isUploadedDocument
              ? "Uploaded proposal"
              : formData.get("documentKind") === "mnda" ? "MNDA" : "Proposal";
          showToast(failedEmail
            ? `${documentLabel} saved, but email was not sent: ${failedEmail.reason || "email service failed."}${messageWarning}`
            : `${requiresSignature ? `${documentLabel} sent for review.` : `${documentLabel} sent for viewing.`}${messageWarning}`
          );
          render();
        } catch (error) {
          showAppError(error, "Send for signature");
        }
      });
    });
  }

  document.querySelectorAll("[data-proposal-inline-edit]").forEach((inlineField) => {
    if (signatureDocumentForm?.contains(inlineField)) return;
    inlineField.addEventListener("input", () => syncInlineProposalField(inlineField));
  });

  const clientForm = document.getElementById("clientForm");
  if (clientForm) {
    const saveClientDraft = (event) => {
      if (!event.target?.name) return;
      state.clientDraft[event.target.name] = event.target.value;
      const cancelButton = clientForm.querySelector("[data-cancel-client-edit]");
      if (cancelButton && hasClientDraft()) cancelButton.hidden = false;
    };
    clientForm.addEventListener("input", (event) => {
      saveClientDraft(event);
    });
    clientForm.addEventListener("change", (event) => {
      saveClientDraft(event);
    });
    clientForm.addEventListener("focusout", (event) => {
      saveClientDraft(event);
    });
    clientForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(event.currentTarget));
      const ccFullName = String(values.ccFullName || "").trim();
      const ccEmail = normalizeEmail(values.ccEmail);
      values.billingEmail = values.invoiceEmail || "";
      delete values.invoiceEmail;
      delete values.ccFullName;
      delete values.ccEmail;

      if (ccFullName && !ccEmail) {
        showToast("Enter CC contact email before saving.");
        return;
      }

      await withActionLock("client-form", event.currentTarget, async () => {
        try {
        if (state.editingClientId) {
          await updateClient(state.editingClientId, values);
          if (ccEmail) {
            await createClientContact({
              clientId: state.editingClientId,
              fullName: ccFullName || ccEmail,
              email: ccEmail
            });
            state.clientContacts = await loadClientContacts();
          }
          state.editingClientId = null;
          state.clientFormOpen = false;
          clearClientDraft();
          showToast(ccEmail ? "Client updated and CC contact added." : "Client updated.");
        } else {
          const createdClient = await createClient(values);
          if (ccEmail && createdClient?.id) {
            await createClientContact({
              clientId: createdClient.id,
              fullName: ccFullName || ccEmail,
              email: ccEmail
            });
            state.clientContacts = await loadClientContacts();
          }
          clearClientDraft();
          state.clientFormOpen = false;
          if (createdClient?.account_setup_email?.sent) {
            showToast(ccEmail ? "Client and CC contact created. Invite emails sent." : "Client created and invite email sent.");
          } else if (createdClient?.account_setup_email?.reason && !createdClient.account_setup_email.disabled) {
            showToast(`Client created, but invite email was not sent: ${createdClient.account_setup_email.reason}`);
          } else {
            showToast(ccEmail ? "Client and CC contact created." : "Client created.");
          }
        }
        state.clients = await loadClients();
        render();
        } catch (error) {
          showAppError(error, "Save client");
        }
      });
    });
  }

  document.querySelectorAll("[data-client-cc-contact-form]").forEach((clientCcContactForm) => {
    clientCcContactForm.addEventListener("click", (event) => {
      event.stopPropagation();
    });
    clientCcContactForm.addEventListener("input", (event) => {
      const form = event.currentTarget;
      const requestId = form.dataset.requestId || state.activeRequest?.id;
      if (!requestId || !event.target?.name) return;
      state.ccContactDrafts[requestId] = {
        ...ccContactDraft(requestId),
        [event.target.name]: event.target.value
      };
    });
    clientCcContactForm.addEventListener("change", (event) => {
      const form = event.currentTarget;
      const requestId = form.dataset.requestId || state.activeRequest?.id;
      if (!requestId || !event.target?.name) return;
      state.ccContactDrafts[requestId] = {
        ...ccContactDraft(requestId),
        [event.target.name]: event.target.value
      };
    });
    clientCcContactForm.addEventListener("focusout", (event) => {
      const form = event.currentTarget;
      const requestId = form.dataset.requestId || state.activeRequest?.id;
      if (!requestId || !event.target?.name) return;
      state.ccContactDrafts[requestId] = {
        ...ccContactDraft(requestId),
        [event.target.name]: event.target.value
      };
    });
    clientCcContactForm.querySelector("[data-cancel-request-cc-contact]")?.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const form = event.currentTarget.closest("[data-client-cc-contact-form]");
      const requestId = form?.dataset.requestId || state.activeRequest?.id;
      clearCcContactDraft(requestId);
      form?.reset();
      render();
    });
    clientCcContactForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      const form = event.currentTarget;
      const requestId = form.dataset.requestId || state.activeRequest?.id;
      if (!requestId) return;
      const values = Object.fromEntries(new FormData(form));
      const contactName = String(values.name || "").trim();
      const contactEmail = normalizeEmail(values.email);
      if (!contactEmail) {
        showToast("Enter a CC contact email.");
        return;
      }

      await withActionLock(`client-cc-${requestId}`, form, async () => {
        try {
          const result = await addRequestClientContact(requestId, {
            name: contactName,
            email: contactEmail
          });
          state.requestClientContacts = await loadRequestClientContacts();
          clearCcContactDraft(requestId);
          form.reset();

          if (!result?.already_exists) {
            const displayName = contactName || contactEmail;
            try {
              await createMessage(
                requestId,
                state.profile.id,
                `${state.profile.full_name || "A client contact"} added ${displayName} as a CC contact.`,
                { notify: false, excludeEmails: [contactEmail] }
              );
              if (state.activeRequest?.id === requestId) {
                await refreshActiveMessages({ markRead: true });
              }
            } catch (messageError) {
              console.warn("[Clients] CC contact activity message failed", messageError);
            }
          }

          if (result?.already_exists && result?.cc_contact_email?.sent) {
            showToast("CC contact was already added. Setup email was sent again.");
          } else if (result?.already_exists) {
            showToast("CC contact is already on this request.");
          } else if (result?.cc_contact_email?.type === "account_setup") {
            showToast("CC contact added and setup email sent.");
          } else {
            showToast("CC contact added and access email sent.");
          }
          render();
        } catch (error) {
          showAppError(error, "Add request CC contact");
        }
      });
    });
  });

  document.querySelectorAll("[data-remove-request-cc-contact]").forEach((button) => {
    button.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      const requestId = button.dataset.requestId;
      const contactId = button.dataset.contactId;
      if (!requestId || !contactId) return;
      if (!window.confirm("Remove this CC contact from the request?")) return;

      await withActionLock(`remove-request-cc-${contactId}`, button, async () => {
        try {
          await removeRequestClientContact(requestId, contactId);
          state.requestClientContacts = await loadRequestClientContacts();
          showToast("CC contact removed from this request.");
          render();
        } catch (error) {
          showAppError(error, "Remove request CC contact");
        }
      });
    });
  });

  document.querySelectorAll("[data-remove-client-contact]").forEach((button) => {
    button.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!canManageClients()) {
        showToast("Only owner/admin can remove saved CC contacts.");
        return;
      }
      const contactId = button.dataset.contactId;
      if (!contactId) return;
      const contactName = button.dataset.contactName || "this CC contact";
      if (!window.confirm(`Remove ${contactName} from this organization and its request CC lists?`)) return;

      await withActionLock(`remove-client-contact-${contactId}`, button, async () => {
        try {
          await removeClientContact(contactId);
          state.clientContacts = await loadClientContacts();
          state.requestClientContacts = await loadRequestClientContacts();
          showToast("CC contact removed.");
          render();
        } catch (error) {
          showAppError(error, "Remove CC contact");
        }
      });
    });
  });

  document.querySelectorAll("[data-edit-client]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      state.editingClientId = button.dataset.editClient;
      state.clientFormOpen = true;
      clearClientDraft();
      state.page = "admin-clients";
      rememberPage();
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });

  const cancelClientEdit = document.querySelector("[data-cancel-client-edit]");
  if (cancelClientEdit) {
    cancelClientEdit.addEventListener("click", () => {
      state.editingClientId = null;
      state.clientFormOpen = false;
      clearClientDraft();
      render();
    });
  }

  document.querySelectorAll("[data-delete-client]").forEach((button) => {
    button.addEventListener("click", async (event) => {
      event.stopPropagation();
      if (!canDelete()) {
        showToast("Only owner/admin can delete clients.");
        return;
      }
      const client = state.clients.find((item) => item.id === button.dataset.deleteClient);
      if (!window.confirm(`Delete ${client?.name || "this client"} and its related requests?`)) return;

      await withActionLock(`delete-client-${button.dataset.deleteClient}`, button, async () => {
        try {
          await deleteClient(button.dataset.deleteClient);
          state.clients = await loadClients();
          state.requests = await loadRequests();
          if (state.editingClientId === button.dataset.deleteClient) state.editingClientId = null;
          if (state.selectedClientId === button.dataset.deleteClient) {
            state.selectedClientId = null;
            state.page = "admin-clients";
            rememberPage();
          }
          showToast("Client deleted.");
          render();
        } catch (error) {
          showAppError(error, "Delete client");
        }
      });
    });
  });

  const requestForm = document.getElementById("requestForm");
  if (requestForm) {
    const saveRequestDraft = () => {
      state.requestDraft = requestDraftFromForm(requestForm);
      state.requestClientSelection = state.requestDraft.clientId || null;
      const cancelButton = requestForm.querySelector("[data-cancel-request-edit]");
      if (cancelButton && hasRequestDraft()) cancelButton.hidden = false;
    };
    requestForm.addEventListener("input", saveRequestDraft);
    requestForm.addEventListener("change", saveRequestDraft);
    requestForm.addEventListener("focusout", saveRequestDraft);
    requestForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const formData = new FormData(event.currentTarget);
      const values = Object.fromEntries(formData);
      const selectedServices = formData.getAll("services").map(String);
      const assignedProfileIds = formData.getAll("assignedProfileIds").map(String);
      const selectedCcEmails = new Set(formData.getAll("ccContactEmails").map(normalizeEmail));
      const editingRequest = state.requests.find((request) => request.id === state.editingRequestId);
      const selectedClientId = editingRequest?.client_id || values.clientId || "";
      const clientContacts = organizationContacts(selectedClientId)
        .filter((contact) => selectedCcEmails.has(normalizeEmail(contact.email)))
        .map((contact) => ({
          name: contact.full_name || "",
          email: contact.email
        }));
      if (!selectedServices.length) {
        showToast("Select at least one service.");
        return;
      }
      await withActionLock("request-form", event.currentTarget, async () => {
        try {
        const previousRequest = state.requests.find((request) => request.id === state.editingRequestId);
        const previousAssignedIds = state.editingRequestId ? assignedProfileIdsForRequest(state.editingRequestId) : [];
        const previousContacts = state.editingRequestId ? clientContactsForRequest(state.editingRequestId) : [];
        const addedCcEmails = newContactEmails(previousContacts, clientContacts);
        const requestPayload = {
          clientId: selectedClientId,
          title: values.title,
          description: values.description,
          serviceType: selectedServices.join(", "),
          dueDate: values.dueDate,
          ownerId: state.profile.id,
          status: values.status
        };

        if (state.editingRequestId) {
          await updateRequest(state.editingRequestId, requestPayload);
          await setRequestAssignments(state.editingRequestId, assignedProfileIds, state.profile.id);
          await setRequestClientContacts(state.editingRequestId, clientContacts);
          if (previousRequest) {
            const updateMessage = requestUpdateMessage({
              previousRequest,
              nextRequest: requestPayload,
              previousAssignedIds,
              nextAssignedIds: assignedProfileIds,
              previousContacts,
              nextContacts: clientContacts,
              actorName: state.profile.full_name
            });
            if (updateMessage) {
              await createMessage(state.editingRequestId, state.profile.id, updateMessage, {
                notify: false,
                excludeEmails: addedCcEmails
              });
            }
          }
          state.editingRequestId = null;
          state.requestFormOpen = false;
          clearRequestDraft();
          showToast("Request updated.");
        } else {
          const createdClient = await createClient({
            name: values.organizationName,
            contactName: values.contactName,
            email: values.contactEmail,
            billingEmail: values.invoiceEmail || values.contactEmail,
            status: "unsigned"
          });
          requestPayload.clientId = createdClient.id;
          const createdRequest = await createRequest(requestPayload);
          await setRequestAssignments(createdRequest.id, assignedProfileIds, state.profile.id);
          await setRequestClientContacts(createdRequest.id, clientContacts);
          await createMessage(
            createdRequest.id,
            state.profile.id,
            serviceVersionMessage({ versionLabel: "Services v1", services: requestPayload.serviceType }),
            { notify: false }
          );
          clearRequestDraft();
          state.requestFormOpen = false;
          showToast("Lead created with its organization and primary contact.");
        }
        await loadPortalData();
        render();
        } catch (error) {
          showAppError(error, "Save request");
        }
      });
    });
  }

  document.querySelectorAll("[data-edit-request]").forEach((button) => {
    button.addEventListener("click", async (event) => {
      event.stopPropagation();
      await withActionLock(`edit-request-${button.dataset.editRequest}`, button, async () => {
        try {
          const [team, assignments] = await Promise.all([
            loadTeam(),
            loadRequestAssignments()
          ]);
          state.team = team;
          state.requestAssignments = assignments;
          clearRequestDraft();
          state.editingRequestId = button.dataset.editRequest;
          state.requestFormOpen = true;
          state.requestClientSelection = state.requests.find((request) => request.id === state.editingRequestId)?.client_id || null;
          state.page = "admin-requests";
          rememberPage();
          render();
          window.scrollTo({ top: 0, behavior: "smooth" });
        } catch (error) {
          showAppError(error, "Load request edit form");
        }
      });
    });
  });

  const cancelRequestEdit = document.querySelector("[data-cancel-request-edit]");
  if (cancelRequestEdit) {
    cancelRequestEdit.addEventListener("click", () => {
      state.editingRequestId = null;
      state.requestFormOpen = false;
      clearRequestDraft();
      render();
    });
  }

  const requestClientSelect = document.querySelector("#requestForm select[name='clientId']");
  if (requestClientSelect) {
    requestClientSelect.addEventListener("change", (event) => {
      const form = event.currentTarget.closest("form");
      if (form) state.requestDraft = requestDraftFromForm(form);
      state.requestClientSelection = event.currentTarget.value;
      render();
    });
  }

  document.querySelectorAll("[data-delete-request]").forEach((button) => {
    button.addEventListener("click", async (event) => {
      event.stopPropagation();
      if (!canDelete()) {
        showToast("Only owner/admin can delete requests.");
        return;
      }
      const request = state.requests.find((item) => item.id === button.dataset.deleteRequest);
      if (!window.confirm(`Delete ${request ? request.title || clientName(request.client_id) : "this lead"}?`)) return;

      await withActionLock(`delete-request-${button.dataset.deleteRequest}`, button, async () => {
        try {
          await deleteRequest(button.dataset.deleteRequest);
          state.requests = await loadRequests();
          state.activeRequest = state.requests[0] || null;
          state.selectedRequestId = null;
          state.editingRequestId = null;
          state.requestClientSelection = null;
          state.page = "admin-requests";
          rememberPage();
          showToast("Request deleted.");
          render();
        } catch (error) {
          showAppError(error, "Delete request");
        }
      });
    });
  });

  const teamForm = document.getElementById("teamForm");
  if (teamForm) {
    const saveTeamDraft = () => {
      state.teamDraft = Object.fromEntries(new FormData(teamForm));
    };
    teamForm.addEventListener("input", saveTeamDraft);
    teamForm.addEventListener("change", saveTeamDraft);
    teamForm.addEventListener("focusout", saveTeamDraft);
    teamForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const formData = new FormData(event.currentTarget);
      const values = {
        ...Object.fromEntries(formData),
        responsibilities: formData.getAll("responsibilities").map((item) => String(item).trim()).filter(Boolean).slice(0, 3)
      };
      await withActionLock("team-form", event.currentTarget, async () => {
        try {
        if (state.editingTeamId) {
          await updateTeamMember(state.editingTeamId, values);
          state.editingTeamId = null;
          state.teamFormOpen = false;
          clearTeamDraft();
          showToast("Team member updated.");
        } else {
          await createTeamMember(values);
          state.teamFormOpen = false;
          clearTeamDraft();
          showToast("Team member added.");
        }
        state.team = await loadTeam();
        render();
        } catch (error) {
          showAppError(error, "Save team member");
        }
      });
    });
  }

  document.querySelectorAll("[data-edit-team]").forEach((button) => {
    button.addEventListener("click", () => {
      clearTeamDraft();
      state.editingTeamId = button.dataset.editTeam;
      state.teamFormOpen = true;
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });

  const cancelTeamForm = document.querySelector("[data-cancel-team-form]");
  if (cancelTeamForm) {
    cancelTeamForm.addEventListener("click", () => {
      state.editingTeamId = null;
      state.teamFormOpen = false;
      clearTeamDraft();
      render();
    });
  }

  document.querySelectorAll("[data-delete-team]").forEach((button) => {
    button.addEventListener("click", async (event) => {
      event.stopPropagation();
      if (button.disabled) return;
      if (!canDelete()) {
        showToast("Only owner/admin can delete team members.");
        return;
      }
      const member = state.team.find((item) => item.id === button.dataset.deleteTeam);
      if (!window.confirm(`Delete ${member?.full_name || "this team member"}?`)) return;

      await withActionLock(`delete-team-${button.dataset.deleteTeam}`, button, async () => {
        try {
          await deleteTeamMember(button.dataset.deleteTeam);
          state.team = await loadTeam();
          showToast("Team member deleted.");
          render();
        } catch (error) {
          showAppError(error, "Delete team member");
        }
      });
    });
  });

  const profileForm = document.getElementById("profileForm");
  if (profileForm) {
    const saveProfileDraft = () => {
      state.profileDraft = Object.fromEntries(new FormData(profileForm));
    };
    profileForm.addEventListener("input", saveProfileDraft);
    profileForm.addEventListener("change", saveProfileDraft);
    profileForm.addEventListener("focusout", saveProfileDraft);
    profileForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(event.currentTarget));
      await withActionLock("profile-form", event.currentTarget, async () => {
        try {
        const updatedProfile = await updateOwnProfile(values);
        if (updatedProfile) state.profile = updatedProfile;
        clearProfileDraft();
        showToast("Profile updated.");
        render();
        } catch (error) {
          showAppError(error, "Update profile");
        }
      });
    });
  }

  attachFileInputRemovers();

  document.querySelectorAll("[data-message-editor]").forEach((editor) => {
    const saveMessageDraft = () => syncMessageEditor(editor);
    editor.addEventListener("input", saveMessageDraft);
    editor.addEventListener("change", saveMessageDraft);
    editor.addEventListener("focusout", saveMessageDraft);
  });

  document.querySelectorAll("[data-editor-command]").forEach((button) => {
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", () => {
      const editor = button.closest(".message-editor-shell")?.querySelector("[data-message-editor]");
      if (!editor) return;
      editor.focus();
      document.execCommand(button.dataset.editorCommand, false);
      syncMessageEditor(editor);
    });
  });

  document.querySelectorAll("[data-editor-block]").forEach((select) => {
    select.addEventListener("mousedown", (event) => event.stopPropagation());
    select.addEventListener("change", () => {
      const editor = select.closest(".message-editor-shell")?.querySelector("[data-message-editor]");
      if (!editor) return;
      editor.focus();
      document.execCommand("formatBlock", false, select.value);
      syncMessageEditor(editor);
    });
  });

  document.querySelectorAll("[data-editor-link]").forEach((button) => {
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", () => {
      const editor = button.closest(".message-editor-shell")?.querySelector("[data-message-editor]");
      if (!editor) return;
      editor.focus();
      const url = window.prompt("Paste a link (https://...)", "https://");
      if (!url || !/^https?:\/\//i.test(url.trim())) return;
      document.execCommand("createLink", false, url.trim());
      syncMessageEditor(editor);
    });
  });

  document.querySelectorAll("[data-action='toggle-message-preview']").forEach((button) => {
    button.addEventListener("click", () => {
      const requestId = button.dataset.previewRequest;
      if (!requestId) return;
      const editor = button.closest("form")?.querySelector("[data-message-editor]");
      if (editor) syncMessageEditor(editor);
      state.messagePreviewOpen[requestId] = !messagePreviewIsOpen(requestId);
      render();
    });
  });

  const form = document.getElementById("messageForm");
  if (form) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const messageForm = event.currentTarget;
      if (messageForm.dataset.submitting === "true") return;
      const editorPayload = messageEditorPayload(messageForm);
      const { message } = editorPayload;
      const file = document.getElementById("attachmentInput").files[0];

      if (!message && !file) {
        showToast("Write a message or choose an attachment first.");
        return;
      }

      await withActionLock(`message-${state.activeRequest.id}`, messageForm, async () => {
        try {
          messageForm.dataset.submitting = "true";
          const messageResult = message
            ? await createMessage(state.activeRequest.id, state.profile.id, message, { html: editorPayload.html })
            : null;
          if (file) await uploadRequestAttachment({ request: state.activeRequest, profile: state.profile, file });
          if (message) addOptimisticMessage(state.activeRequest.id, message, false, editorPayload.html);
          clearMessageComposer(messageForm, state.activeRequest.id);
          try {
            await refreshActiveMessages({ markRead: true });
          } catch (refreshError) {
            // The write and email may have succeeded even when the follow-up
            // read is temporarily unavailable. Keep the optimistic message
            // visible and let polling reconcile it later.
            console.warn(`[${APP_NAME}] Message refresh after send failed`, refreshError);
          }
          const deliveryWarning = messageResult?.deliveryWarning;
          showToast(deliveryWarning
            ? `Message saved, but email delivery was not confirmed: ${deliveryWarning}`
            : (message ? "Message sent." : "Attachment uploaded."));
          render();
        } catch (error) {
          showAppError(error, "Send client message");
        } finally {
          delete messageForm.dataset.submitting;
        }
      });
    });
  }

  const internalMessageForm = document.getElementById("internalMessageForm");
  if (internalMessageForm) {
    internalMessageForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const messageForm = event.currentTarget;
      if (messageForm.dataset.submitting === "true") return;
      const editorPayload = messageEditorPayload(messageForm);
      const { message } = editorPayload;
      const file = document.getElementById("internalAttachmentInput").files[0];

      if (!message && !file) {
        showToast("Write a message or choose an attachment first.");
        return;
      }

      await withActionLock(`internal-message-${state.activeRequest.id}`, messageForm, async () => {
        try {
          messageForm.dataset.submitting = "true";
          const messageResult = message
            ? await createMessage(state.activeRequest.id, state.profile.id, message, { html: editorPayload.html })
            : null;
          if (file) await uploadRequestAttachment({ request: state.activeRequest, profile: state.profile, file });
          if (message) addOptimisticMessage(state.activeRequest.id, message, true, editorPayload.html);
          clearMessageComposer(messageForm, state.activeRequest.id);
          try {
            await refreshActiveMessages({ markRead: true });
          } catch (refreshError) {
            console.warn(`[${APP_NAME}] Internal message refresh after send failed`, refreshError);
          }
          const deliveryWarning = messageResult?.deliveryWarning;
          showToast(deliveryWarning
            ? `Message saved, but email delivery was not confirmed: ${deliveryWarning}`
            : (message ? "Message sent." : "Attachment uploaded."));
          render();
        } catch (error) {
          showAppError(error, "Send internal message");
        } finally {
          delete messageForm.dataset.submitting;
        }
      });
    });
  }

  document.querySelectorAll("[data-file-id]").forEach((button) => {
    button.addEventListener("click", async () => {
      const deliverable = state.deliverables.find((item) => item.files?.id === button.dataset.fileId);
      if (!deliverable?.files) return;
      try {
        const url = await createSignedDownload(deliverable.files);
        downloadFromUrl(url, deliverable.files.file_name || deliverable.title || "deliverable");
      } catch (error) {
        showAppError(error, "Download deliverable");
      }
    });
  });

  document.querySelectorAll("[data-attachment-id]").forEach((button) => {
    button.addEventListener("click", async () => {
      const message = state.messages.find((item) => String(item.attachment?.id) === String(button.dataset.attachmentId));
      if (!message?.attachment) return;
      try {
        const url = await createSignedDownload(message.attachment);
        downloadFromUrl(url, message.attachment.file_name || "attachment");
      } catch (error) {
        showAppError(error, "Download attachment");
      }
    });
  });

  document.querySelectorAll("[data-action='toggle-message']").forEach((button) => {
    button.addEventListener("click", () => {
      const text = button.closest(".message-card")?.querySelector("[data-message-text]");
      if (!text) return;
      const isCollapsed = text.classList.toggle("is-collapsed");
      button.textContent = isCollapsed ? "Show More" : "Show Less";
      button.setAttribute("aria-expanded", String(!isCollapsed));
    });
  });

  document.querySelectorAll("[data-action='refresh-messages']").forEach((button) => {
    button.addEventListener("click", async () => {
      const requestId = state.activeRequest?.id;
      if (!requestId) return;
      await withActionLock("refresh-messages", button, async () => {
        try {
          let syncResult = null;
          try {
            syncResult = await requestProtonInboundSync(requestId);
          } catch (syncError) {
            console.warn(`[${APP_NAME}] Proton sync trigger failed`, syncError);
          }
          if (syncResult?.requested) {
            // The worker may acknowledge a queued refresh before its IMAP pass
            // finishes. Re-read briefly so a newly imported message appears
            // without requiring a second manual click.
            for (let attempt = 0; attempt < 5; attempt += 1) {
              const beforeLatest = messageCreatedAt(state.messagesByRequest[requestId] || []);
              await new Promise((resolve) => window.setTimeout(resolve, attempt === 0 ? 750 : 1000));
              await refreshActiveMessages({ markRead: attempt === 0 });
              const afterLatest = messageCreatedAt(state.messages);
              if (afterLatest && afterLatest !== beforeLatest) break;
            }
          }
          if (!syncResult?.requested) await refreshActiveMessages({ markRead: true });
          showToast(syncResult?.requested
            ? "Proton sync requested and messages refreshed."
            : "Messages refreshed, but immediate Proton sync is not configured yet.");
          scrollConversationToEnd({ behavior: "auto" });
        } catch (error) {
          showAppError(error, "Refresh messages");
        }
      });
    });
  });

  document.querySelectorAll("[data-action='toggle-message-sound']").forEach((button) => {
    button.addEventListener("click", async () => {
      state.messageSoundEnabled = !state.messageSoundEnabled;
      window.localStorage.setItem("requestManagementMessageSound", String(state.messageSoundEnabled));
      if (state.messageSoundEnabled) {
        const context = messageAudioContextInstance();
        if (context?.state === "suspended") await context.resume().catch(() => {});
        // Play a short test chime so the user can confirm browser volume and
        // the audio permission before waiting for an inbound message.
        playMessageNotificationSound();
        showToast("New-message sound enabled.");
      } else {
        showToast("New-message sound muted.");
      }
      render();
    });
  });

  const signOutButton = document.getElementById("signOut");
  if (signOutButton) {
    signOutButton.addEventListener("click", handleLogout);
  }

  const passwordForm = document.getElementById("passwordForm");
  if (passwordForm) {
    passwordForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const values = Object.fromEntries(new FormData(form));
      if (values.password !== values.confirmPassword) {
        showToast("Passwords do not match.");
        return;
      }
      try {
        await updatePassword(values.password);
        state.profile = { ...state.profile, must_change_password: false };
        state.showPasswordForm = false;
        clearPasswordRecoveryUrl();
        form.reset();
        showToast("Password updated.");
        render();
      } catch (error) {
        showAppError(error);
      }
    });
  }
}

function attachFileInputRemovers() {
  document.querySelectorAll("input[type='file']").forEach((input) => {
    const row = document.querySelector(`[data-selected-file-for="${input.id}"]`);
    const fileName = row?.querySelector("[data-selected-file-name]");
    const updateSelectedFile = () => {
      const file = input.files?.[0];
      if (!row || !fileName) return;
      if (file) {
        fileName.textContent = file.name;
        row.hidden = false;
      } else {
        fileName.textContent = "";
        row.hidden = true;
      }
    };
    input.addEventListener("change", updateSelectedFile);
    updateSelectedFile();
  });

  document.querySelectorAll("[data-clear-file]").forEach((button) => {
    button.addEventListener("click", () => {
      const input = document.getElementById(button.dataset.clearFile);
      if (!input) return;
      input.value = "";
      input.dispatchEvent(new Event("change", { bubbles: true }));
      input.focus();
    });
  });
}

function attachPasswordToggles() {
  document.querySelectorAll("[data-toggle-password]").forEach((checkbox) => {
    checkbox.addEventListener("change", () => {
      const scope = checkbox.closest("form") || document;
      const fieldNames = String(checkbox.dataset.togglePassword || "")
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean);
      fieldNames.forEach((name) => {
        const input = scope.querySelector(`[name="${name}"]`);
        if (!input) return;
        input.type = checkbox.checked ? "text" : "password";
      });
    });
  });
}

async function handleLogout() {
  if (!window.confirm("Are you sure you want to log out?")) return;

  try {
    await signOut();
    resetSessionState();
    localStorage.removeItem(LAST_PAGE_KEY);
    if (isLocalAutoLoginMode()) {
      state.loading = true;
      render();
      state.session = await getSession();
      await loadPortalData();
      state.page = defaultPage();
      state.loading = false;
      showToast("Local test session restored.");
      render();
      return;
    }
    render();
  } catch (error) {
    showAppError(error);
  }
}

function resetSessionState() {
  state.session = null;
  state.profile = null;
  state.clientPortalDisabled = false;
  state.requests = [];
  state.activeRequest = null;
  state.messages = [];
  state.messagesByRequest = {};
  state.messageAttachmentsLoaded = {};
  state.unreadCounts = {};
  state.deliverables = [];
  state.history = [];
  state.clients = [];
  state.clientContacts = [];
  state.team = [];
  state.requestAssignments = [];
  state.requestClientContacts = [];
  state.signatureDocuments = [];
  state.publicSignature = null;
  state.publicSignatureDraft = {};
  state.publicSignatureToken = "";
  state.messageDrafts = {};
  state.clientDraft = {};
  state.requestDraft = {};
  state.teamDraft = {};
  state.profileDraft = {};
  state.skipClientDraftCapture = false;
  state.skipRequestDraftCapture = false;
  state.skipTeamDraftCapture = false;
  state.skipProfileDraftCapture = false;
  state.skipMessageDraftCapture = false;
  state.ccContactDrafts = {};
  state.signatureDraft = {};
  state.signatureDocumentKind = "proposal";
  state.pendingActions = new Set();
  state.aiAssistantDraft = "";
  state.aiAssistantMessages = [];
  state.aiAssistantLeadDraft = null;
  state.aiAssistantLeadDraftMissing = [];
  state.aiAssistantSessionId = 0;
  state.selectedRequestId = null;
  state.selectedSignatureDocumentId = null;
  state.requestClientSelection = null;
  state.signatureClientSelection = null;
  state.editingClientId = null;
  state.editingRequestId = null;
  state.editingTeamId = null;
  state.clientFormOpen = false;
  state.requestFormOpen = false;
  state.proposalFormOpen = false;
  state.teamFormOpen = false;
  state.showPasswordForm = false;
  state.authView = "signin";
  state.loadError = "";
  state.page = "dashboard";
}

onAuthStateChange((session, event) => {
  window.setTimeout(async () => {
    const currentUserId = state.session?.user?.id || null;
    const nextUserId = session?.user?.id || null;

    if (event === "INITIAL_SESSION") {
      return;
    }

    if (event === "TOKEN_REFRESHED" || (event === "SIGNED_IN" && state.profile && currentUserId === nextUserId)) {
      state.session = session;
      return;
    }

    const generation = ++loadGeneration;
    state.session = session;
    const recoveryFlow = isPasswordRecoveryFlow(event);
    if (session) {
      if (recoveryFlow) {
        state.authView = "reset-password";
        state.loading = false;
        state.loadError = "";
        render();
        return;
      }
      const hasExistingPortal = Boolean(state.profile);
      state.loading = !hasExistingPortal;
      state.loadError = "";
      if (!hasExistingPortal) render();
      try {
        const pageBeforeRefresh = state.page;
        const requestBeforeRefresh = state.activeRequest?.id;
        await withTimeout(loadPortalData(), "Account data loading");
        if (hasExistingPortal && pageIsAllowed(pageBeforeRefresh)) {
          state.page = pageBeforeRefresh;
          if (requestBeforeRefresh) {
            state.activeRequest = state.requests.find((request) => request.id === requestBeforeRefresh) || state.activeRequest;
            state.selectedRequestId = state.activeRequest?.id || null;
          }
        } else {
          await restorePageAfterPortalLoad();
        }
        syncBrowserHistory({ replace: true });
      } catch (error) {
        await returnToSignInAfterLoadFailure(error, `${event || "Auth"} account loading`, {
          keepCurrentPortal: hasExistingPortal
        });
        return;
      } finally {
        if (generation !== loadGeneration) return;
        state.loading = false;
        render();
      }
    } else {
      if (recoveryFlow) {
        state.session = null;
        state.authView = "reset-password";
        state.loadError = "";
        state.loading = false;
        render();
        return;
      }
      resetSessionState();
      state.loadError = "";
      state.loading = false;
      render();
    }
  }, 0);
});

window.addEventListener("popstate", async () => {
  if (!state.session || state.loading) return;
  const params = new URLSearchParams(window.location.search);
  const page = params.get("page") || defaultPage();
  const requestId = params.get("request");
  if (!pageIsAllowed(page) || (pageUsesRequestParam(page) && !requestId)) {
    await goToPage(defaultPage(), { replace: true, scroll: false });
    return;
  }
  if (requestId && pageUsesRequestParam(page)) {
    await setActiveRequest(requestId, { page, markRead: isConversationPage(page) });
  } else {
    state.page = page;
    rememberPage();
  }
  syncMessageRealtimeSubscription(page);
  render();
});

window.setInterval(pollActiveMessages, MESSAGE_POLL_MS);
window.setInterval(() => refreshUnreadCounts(), UNREAD_POLL_MS);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    syncMessageRealtimeSubscription();
    pollActiveMessages();
    refreshUnreadCounts();
  } else {
    clearMessageRealtimeSubscription();
  }
});
window.addEventListener("focus", () => {
  syncMessageRealtimeSubscription();
  pollActiveMessages();
});

boot();
