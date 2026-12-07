import { appConfig, canonicalAppUrl } from "./config.js";
import { isSupabaseConfigured, supabase } from "./supabase.js";

const demoIds = {
  clientId: "00000000-0000-4000-8000-000000000001",
  userId: "00000000-0000-4000-8000-000000000002",
  adminId: "00000000-0000-4000-8000-000000000099",
  requestId: "00000000-0000-4000-8000-000000000003"
};

const demoProfile = {
  id: demoIds.userId,
  full_name: "Dana Whitfield",
  email: "dana.whitfield@northwindhealth.com",
  role: "client",
  client_id: demoIds.clientId,
  job_title: "Product Director",
  phone: "",
  must_change_password: false,
  clients: {
    id: demoIds.clientId,
    name: "Northwind Health",
    primary_contact_name: "Dana Whitfield",
    primary_contact_email: "dana.whitfield@northwindhealth.com",
    billing_email: "ap@northwindhealth.com",
    created_at: "2025-10-08T00:00:00.000Z"
  }
};

const demoAdminProfile = {
  id: demoIds.adminId,
  full_name: "Sani Thakur",
  email: "sanithakur544@gmail.com",
  role: "owner",
  client_id: null,
  job_title: "Owner",
  phone: "",
  must_change_password: false,
  clients: null
};

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function publicAppOrigin() {
  if (typeof window === "undefined") return canonicalAppUrl;
  const configured = import.meta.env?.VITE_PUBLIC_APP_URL;
  if (configured) return String(configured).replace(/\/+$/, "");
  if (window.location.hostname.endsWith(".vercel.app")) return canonicalAppUrl;
  return window.location.origin;
}

function normalizeRequestStatus(status) {
  const value = String(status || "new").trim();
  if (["completed", "documentation_issued"].includes(value)) return "closed";
  if (["quote_sent"].includes(value)) return "scoping";
  if (["agreement_pending", "agreement_acknowledged"].includes(value)) return "agreement";
  if (["remediation", "client_fixes", "delivered", "tracker_uploaded"].includes(value)) return "in_progress";
  return value || "new";
}

function isLocalAdminMode() {
  return Boolean(
    appConfig.localAdminMode
    && typeof window !== "undefined"
    && ["localhost", "127.0.0.1"].includes(window.location.hostname)
  );
}

function localView() {
  if (typeof window === "undefined") return "admin";
  const requestedView = new URLSearchParams(window.location.search).get("view");
  if (requestedView === "client") return "client";
  if (requestedView === "admin") return "admin";
  if ((appConfig.localClientPorts || []).includes(window.location.port)) return "client";
  return appConfig.localView || "admin";
}

function isConfiguredAdminEmail(email) {
  return (appConfig.adminEmails || []).map(normalizeEmail).includes(normalizeEmail(email));
}

function useLocalAdminProxy() {
  return Boolean(isLocalAdminMode() && appConfig.localSupabaseAdminProxy);
}

export function isLocalAutoLoginMode() {
  return isLocalAdminMode() || useDemo();
}

async function localApi(path, options = {}) {
  const baseUrl = appConfig.localProxyUrl || "/api";
  const separator = path.includes("?") ? "&" : "?";
  const pathWithView = useLocalAdminProxy()
    ? `${path}${separator}view=${encodeURIComponent(localView())}`
    : path;
  let accessToken = "";
  try {
    const { data } = await supabase.auth.getSession();
    accessToken = data?.session?.access_token || "";
  } catch {
    accessToken = "";
  }
  const response = await fetch(`${baseUrl}${pathWithView}`, {
    ...options,
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(options.headers || {})
    }
  });

  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json")
    ? await response.json()
    : await response.text();

  if (!response.ok) {
    const message = typeof payload === "string" ? payload : payload?.error;
    throw new Error(message || `Local Supabase API failed: ${response.status}`);
  }

  return payload;
}

async function appApi(path, options = {}) {
  let accessToken = "";
  try {
    const { data } = await supabase.auth.getSession();
    accessToken = data?.session?.access_token || "";
  } catch {
    accessToken = "";
  }

  const response = await fetch(`/api${path}`, {
    ...options,
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(options.headers || {})
    }
  });

  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json")
    ? await response.json()
    : await response.text();

  if (!response.ok) {
    const message = typeof payload === "string" ? payload : payload?.error;
    throw new Error(message || `Server API failed: ${response.status}`);
  }

  return payload;
}

function isServerRouteMissing(error) {
  const message = String(error?.message || "");
  return message.includes("The page could not be found")
    || message.includes("DNS_HOSTNAME_RESOLVED_PRIVATE")
    || message.includes("404");
}

async function fileToBase64(file) {
  const buffer = await file.arrayBuffer();
  let binary = "";
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

function configuredAdminProfile(user) {
  const email = normalizeEmail(user?.email);
  return {
    id: user?.id || demoIds.adminId,
    full_name: email === "sanithakur544@gmail.com" ? "Sani Thakur" : email,
    email,
    role: "owner",
    client_id: null,
    job_title: "Owner",
    phone: "",
    must_change_password: false,
    clients: null
  };
}

function demoSession() {
  if (isLocalAdminMode()) {
    return {
      user: {
        id: demoIds.adminId,
        email: demoAdminProfile.email
      }
    };
  }

  const storedEmail = localStorage.getItem("requestManagementDemoEmail");
  if (!storedEmail) return null;
  const normalizedEmail = normalizeEmail(storedEmail);
  const teamMember = demoTeam.find((member) => member.email === normalizedEmail);
  return {
    user: {
      id: teamMember?.id || (normalizedEmail === demoAdminProfile.email ? demoIds.adminId : demoIds.userId),
      email: storedEmail
    }
  };
}

let demoMessages = [
  {
    id: "m1",
    request_id: demoIds.requestId,
    sender_id: "team-1",
    message: "Scope confirmed: WCAG 2.1 AA audit of the marketing site and member portal, plus a VPAT 2.5 Rev. Kickoff Monday.",
    is_internal: false,
    created_at: "2026-08-24T09:12:00.000Z",
    profiles: { full_name: "Kris Rivenburgh", role: "project_manager" }
  },
  {
    id: "m2",
    request_id: demoIds.requestId,
    sender_id: demoIds.userId,
    message: "Confirmed. Staging credentials are in the shared vault under Northwind / Accessible.",
    is_internal: false,
    created_at: "2026-08-24T14:40:00.000Z",
    profiles: { full_name: "Dana Whitfield", role: "client" }
  },
  {
    id: "m3",
    request_id: demoIds.requestId,
    sender_id: "team-1",
    message: "Audit report is posted under Deliverables. 146 issues, 38 of them critical. Everything is loaded into Accessibility Tracker with recommended fixes.",
    is_internal: false,
    created_at: "2026-09-04T11:05:00.000Z",
    profiles: { full_name: "Kris Rivenburgh", role: "project_manager" }
  },
  {
    id: "m4",
    request_id: demoIds.requestId,
    sender_id: demoIds.userId,
    message: "Engineering has cleared the critical set. Working through serious issues this sprint.",
    is_internal: false,
    created_at: "2026-09-15T16:22:00.000Z",
    profiles: { full_name: "Dana Whitfield", role: "client" }
  }
];

let demoSignatureDocuments = [];
let demoProposalApprovals = new Set();
let demoRequestClientContacts = [];

const demoRequests = [
  {
    id: demoIds.requestId,
    request_number: "REQ-1001",
    client_id: demoIds.clientId,
    title: "Northwind Health WCAG Audit + VPAT",
    description: "Your team is fixing the issues listed in the audit report. Tell us when you are ready and we will begin validation.",
    service_type: "WCAG 2.1 AA Audit - marketing site and member portal",
    status: "in_progress",
    due_date: "2026-09-30",
    created_at: "2026-08-24T00:00:00.000Z",
    updated_at: "2026-09-18T08:30:00.000Z",
    closed_at: null
  }
];

const demoClients = [
  {
    id: demoIds.clientId,
    name: "Northwind Health",
    primary_contact_name: "Dana Whitfield",
    primary_contact_email: "dana.whitfield@northwindhealth.com",
    billing_email: "ap@northwindhealth.com",
    status: "active",
    created_at: "2025-10-08T00:00:00.000Z"
  },
  {
    id: "00000000-0000-4000-8000-000000000004",
    name: "Apex Retail",
    primary_contact_name: "Maya Shah",
    primary_contact_email: "maya@apexretail.com",
    billing_email: "billing@apexretail.com",
    status: "active",
    created_at: "2026-01-12T00:00:00.000Z"
  }
];

const demoTeam = [
  { id: demoIds.adminId, full_name: "Sani Thakur", email: "sanithakur544@gmail.com", role: "owner", job_title: "Owner" },
  { id: "team-1", full_name: "Kris Rivenburgh", email: "kris@accessible.org", role: "project_manager", job_title: "Project Manager" },
  { id: "team-2", full_name: "John Davis", email: "john@accessible.org", role: "developer", job_title: "Accessibility Developer" },
  { id: "team-3", full_name: "Sarah Jones", email: "sarah@accessible.org", role: "reviewer", job_title: "Reviewer" }
];

const demoHistory = [
  {
    id: "history-1",
    request_number: "REQ-0912",
    client_id: demoIds.clientId,
    title: "Mobile app audit - iOS and Android",
    description: "WCAG 2.1 AA audit of the Northwind member app. Completed and validated March 2026.",
    service_type: "Mobile accessibility audit",
    status: "closed",
    closed_at: "2026-03-27T00:00:00.000Z",
    created_at: "2026-02-19T00:00:00.000Z"
  },
  {
    id: "history-2",
    request_number: "REQ-0724",
    client_id: demoIds.clientId,
    title: "VPAT 2.4 Rev - member portal",
    description: "VPAT completed and ACR issued for the 2025 procurement cycle.",
    service_type: "VPAT / ACR",
    status: "closed",
    closed_at: "2025-10-08T00:00:00.000Z",
    created_at: "2025-09-18T00:00:00.000Z"
  }
];

const demoDeliverables = [
  {
    id: "d1",
    request_id: demoIds.requestId,
    title: "Northwind Health - WCAG 2.1 AA Audit Report.pdf",
    version: "1.0",
    status: "sent",
    sent_at: "2026-09-04T00:00:00.000Z",
    created_at: "2026-09-04T00:00:00.000Z",
    files: {
      id: "file-1",
      bucket_name: "deliverables",
      storage_path: `${demoIds.clientId}/${demoIds.requestId}/audit-report.pdf`,
      file_name: "Northwind Health - WCAG 2.1 AA Audit Report.pdf"
    }
  },
  {
    id: "d2",
    request_id: demoIds.requestId,
    title: "Issue export for Accessibility Tracker.csv",
    version: "1.0",
    status: "sent",
    sent_at: "2026-09-04T00:00:00.000Z",
    created_at: "2026-09-04T00:00:00.000Z",
    files: {
      id: "file-2",
      bucket_name: "deliverables",
      storage_path: `${demoIds.clientId}/${demoIds.requestId}/issue-export.csv`,
      file_name: "Issue export for Accessibility Tracker.csv"
    }
  }
];

function useDemo() {
  return appConfig.demoMode || !isSupabaseConfigured;
}

export async function getSession() {
  if (isLocalAdminMode() || useDemo()) {
    return demoSession();
  }

  if (typeof window !== "undefined") {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    if (code) {
      const exchange = await supabase.auth.exchangeCodeForSession(code);
      if (exchange.error) throw exchange.error;
    }
  }

  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data.session;
}

export async function signInWithPassword(email, password) {
  if (useLocalAdminProxy()) {
    const data = await localApi("/auth/password", {
      method: "POST",
      body: JSON.stringify({ email, password })
    });
    return {
      user: {
        id: data.user?.id || demoIds.adminId,
        email: data.user?.email || normalizeEmail(email)
      }
    };
  }

  if (isLocalAdminMode() || useDemo()) {
    localStorage.setItem("requestManagementDemoEmail", normalizeEmail(email));
    return demoSession();
  }

  const { data, error } = await supabase.auth.signInWithPassword({
    email: normalizeEmail(email),
    password
  });
  if (error) throw error;
  return data.session;
}

export async function sendPasswordReset(email) {
  if (isLocalAdminMode() || useDemo()) {
    return;
  }

  const { error } = await supabase.auth.resetPasswordForEmail(normalizeEmail(email), {
    redirectTo: `${publicAppOrigin()}?mode=password-reset&type=recovery`
  });
  if (error) throw error;
}

export async function completePasswordRecoverySession() {
  if (isLocalAdminMode() || useDemo()) return demoSession();
  if (!supabase) return null;

  const params = new URLSearchParams(window.location.search);
  const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const code = params.get("code");
  const tokenHash = params.get("token_hash") || hashParams.get("token_hash");
  if (code) {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) throw error;
    return data.session;
  }

  if (tokenHash) {
    const { data, error } = await supabase.auth.verifyOtp({
      token_hash: tokenHash,
      type: "recovery"
    });
    if (error) throw error;
    return data.session;
  }

  const accessToken = hashParams.get("access_token");
  const refreshToken = hashParams.get("refresh_token");
  if (accessToken && refreshToken) {
    const { data, error } = await supabase.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken
    });
    if (error) throw error;
    return data.session;
  }

  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data.session;
}

export async function updatePassword(password) {
  if (useLocalAdminProxy()) {
    await localApi("/password", {
      method: "POST",
      body: JSON.stringify({ password })
    });
    return;
  }

  if (isLocalAdminMode() || useDemo()) {
    return;
  }

  const { error } = await supabase.auth.updateUser({ password });
  if (error) throw error;

  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;

  const rpc = await supabase.rpc("mark_password_changed");
  if (!rpc.error) return;

  const { error: profileError } = await supabase
    .from("profiles")
    .update({ must_change_password: false })
    .eq("id", userData.user.id);
  if (profileError) throw rpc.error;
}

export async function signOut() {
  if (isLocalAdminMode() || useDemo()) {
    localStorage.removeItem("requestManagementDemoEmail");
    return;
  }

  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}

export function onAuthStateChange(callback) {
  if (isLocalAdminMode() || useDemo()) {
    return { data: { subscription: { unsubscribe() {} } } };
  }

  return supabase.auth.onAuthStateChange((event, session) => callback(session, event));
}

export async function loadProfile() {
  if (useLocalAdminProxy()) {
    return localApi("/profile");
  }

  if (isLocalAdminMode()) {
    return demoAdminProfile;
  }

  if (useDemo()) {
    const session = demoSession();
    const sessionEmail = normalizeEmail(session?.user?.email);
    const teamMember = demoTeam.find((member) => member.email === sessionEmail);
    if (teamMember) {
      return {
        id: teamMember.id,
        full_name: teamMember.full_name,
        email: teamMember.email,
        role: teamMember.role,
        client_id: null,
        job_title: teamMember.job_title,
        phone: "",
        must_change_password: false,
        clients: null
      };
    }
    return sessionEmail === demoAdminProfile.email
      ? demoAdminProfile
      : { ...demoProfile, email: session?.user?.email || demoProfile.email };
  }

  try {
    return await appApi("/profile");
  } catch (error) {
    const message = String(error.message || "");
    if (
      message.includes("Please sign in again")
      || message.includes("session expired")
      || message.includes("Your session expired")
    ) {
      throw error;
    }
    console.warn("[Clients] Server profile route failed; trying browser profile fallback.", error);
  }

  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const authUser = userData.user;

  const { data, error } = await supabase
    .from("profiles")
    .select("id, full_name, email, role, client_id, job_title, phone, must_change_password, clients(id, name, primary_contact_name, primary_contact_email, billing_email, created_at)")
    .or(`id.eq.${authUser.id},email.eq.${normalizeEmail(authUser.email)}`)
    .maybeSingle();

  if (error) {
    if (String(error.message || "").includes("must_change_password")) {
      const fallback = await supabase
        .from("profiles")
        .select("id, full_name, email, role, client_id, job_title, phone, clients(id, name, primary_contact_name, primary_contact_email, billing_email, created_at)")
        .or(`id.eq.${authUser.id},email.eq.${normalizeEmail(authUser.email)}`)
        .maybeSingle();
      if (fallback.error) throw fallback.error;
      if (fallback.data) return { ...fallback.data, must_change_password: false };
    }
    if (isConfiguredAdminEmail(authUser.email)) return configuredAdminProfile(authUser);
    throw error;
  }

  if (!data) {
    if (isConfiguredAdminEmail(authUser.email)) return configuredAdminProfile(authUser);
    throw new Error(`No profile found for ${authUser.email}. Create a row in public.profiles with the correct role and client_id.`);
  }

  if (isConfiguredAdminEmail(data.email || authUser.email) && data.role !== "owner") {
    return { ...data, role: "owner", client_id: null, clients: null, job_title: data.job_title || "Owner" };
  }

  return data;
}

export async function updateOwnProfile({ fullName, email, jobTitle, phone }) {
  if (useLocalAdminProxy()) {
    const body = { fullName, email };
    if (jobTitle !== undefined) body.jobTitle = jobTitle;
    if (phone !== undefined) body.phone = phone;
    return localApi("/profile", {
      method: "PUT",
      body: JSON.stringify(body)
    });
  }

  if (useDemo()) return null;

  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;

  const updates = {
    full_name: fullName,
    email: normalizeEmail(email || userData.user.email)
  };
  if (jobTitle !== undefined) updates.job_title = jobTitle || null;
  if (phone !== undefined) updates.phone = phone || null;

  const { data, error } = await supabase
    .from("profiles")
    .update(updates)
    .eq("id", userData.user.id)
    .select("id, full_name, email, role, client_id, job_title, phone, must_change_password, clients(id, name, primary_contact_name, primary_contact_email, billing_email, created_at)")
    .single();

  if (error) throw error;
  return data;
}

export async function loadRequests() {
  if (useLocalAdminProxy()) return localApi("/requests");
  if (useDemo()) return demoRequests;

  const { data, error } = await supabase
    .from("requests")
    .select("id, request_number, client_id, title, description, service_type, status, due_date, created_at, updated_at, closed_at")
    .order("updated_at", { ascending: false });

  if (error) throw error;
  return data ?? [];
}

export async function loadRequestAssignments() {
  if (useDemo()) return [];
  try {
    return await localApi("/request-assignments");
  } catch (error) {
    if (useLocalAdminProxy()) throw error;
  }

  const { data, error } = await supabase
    .from("request_assignments")
    .select("request_id, profile_id, user_id, assigned_by, created_at");

  if (error) {
    if (String(error.message || "").includes("profile_id")) {
      const fallback = await supabase
        .from("request_assignments")
        .select("request_id, user_id, assigned_by, created_at");
      if (fallback.error) throw fallback.error;
      return (fallback.data ?? []).map((assignment) => ({
        ...assignment,
        profile_id: assignment.user_id
      }));
    }
    if (String(error.message || "").includes("user_id")) {
      const fallback = await supabase
        .from("request_assignments")
        .select("request_id, profile_id, assigned_by, created_at");
      if (fallback.error) throw fallback.error;
      return (fallback.data ?? []).map((assignment) => ({
        ...assignment,
        profile_id: assignment.profile_id
      }));
    }
    if (String(error.message || "").includes("request_assignments")) return [];
    throw error;
  }
  return (data ?? []).map((assignment) => ({
    ...assignment,
    profile_id: assignment.profile_id || assignment.user_id
  }));
}

export async function loadRequestClientContacts() {
  if (useDemo()) return demoRequestClientContacts;
  try {
    return await localApi("/request-client-contacts");
  } catch (error) {
    if (useLocalAdminProxy()) throw error;
  }
  try {
    return await appApi("/request-client-contacts");
  } catch (error) {
    if (!isServerRouteMissing(error) && !String(error.message || "").includes("request_client_contacts")) throw error;
  }

  const { data, error } = await supabase
    .from("request_client_contacts")
    .select("id, request_id, profile_id, name, email, created_at");

  if (error) {
    if (String(error.message || "").includes("request_client_contacts")) return [];
    throw error;
  }
  return data ?? [];
}

export async function setRequestClientContacts(requestId, contacts = []) {
  const normalizedContacts = (contacts || [])
    .map((contact) => ({
      name: String(contact.name || "").trim(),
      email: normalizeEmail(contact.email)
    }))
    .filter((contact) => contact.email);

  if (useDemo()) return;
  try {
    await localApi(`/request-client-contacts/${requestId}`, {
      method: "PUT",
      body: JSON.stringify({ contacts: normalizedContacts })
    });
    return;
  } catch (error) {
    if (useLocalAdminProxy()) throw error;
  }
  try {
    await appApi(`/request-client-contacts/${requestId}`, {
      method: "PUT",
      body: JSON.stringify({ contacts: normalizedContacts })
    });
    return;
  } catch (error) {
    if (!isServerRouteMissing(error) && !String(error.message || "").includes("request_client_contacts")) throw error;
  }

  const deleted = await supabase
    .from("request_client_contacts")
    .delete()
    .eq("request_id", requestId);
  if (deleted.error) {
    if (String(deleted.error.message || "").includes("request_client_contacts")) return;
    throw deleted.error;
  }

  if (!normalizedContacts.length) return;

  const uniqueContacts = Array.from(new Map(normalizedContacts.map((contact) => [contact.email, contact])).values());
  const { data: profiles } = await supabase
    .from("profiles")
    .select("id, email")
    .in("email", uniqueContacts.map((contact) => contact.email));
  const profileByEmail = Object.fromEntries((profiles || []).map((profile) => [normalizeEmail(profile.email), profile]));

  const { error } = await supabase
    .from("request_client_contacts")
    .insert(uniqueContacts.map((contact) => ({
      request_id: requestId,
      profile_id: profileByEmail[contact.email]?.id || null,
      name: contact.name || null,
      email: contact.email
    })));
  if (error) throw error;
}

export async function addRequestClientContact(requestId, contact = {}) {
  const normalizedContact = {
    name: String(contact.name || "").trim(),
    email: normalizeEmail(contact.email)
  };
  if (!normalizedContact.email) throw new Error("Enter a CC contact email.");

  if (useDemo()) {
    const contactRecord = {
      id: `demo-cc-${Date.now()}`,
      request_id: requestId,
      profile_id: null,
      name: normalizedContact.name || null,
      email: normalizedContact.email,
      created_at: new Date().toISOString()
    };
    demoRequestClientContacts.push(contactRecord);
    return {
      ok: true,
      contact: contactRecord,
      cc_contact_email: { sent: true, type: "account_setup" }
    };
  }

  if (useLocalAdminProxy()) {
    return await localApi(`/request-client-contacts/${requestId}`, {
      method: "POST",
      body: JSON.stringify({ contact: normalizedContact })
    });
  }

  return appApi("/request-client-contact", {
    method: "POST",
    body: JSON.stringify({ requestId, contact: normalizedContact })
  });
}

export async function removeRequestClientContact(requestId, contactId) {
  if (!requestId || !contactId) throw new Error("Request and CC contact are required.");
  if (useDemo()) {
    const index = demoRequestClientContacts.findIndex((contact) => (
      contact.request_id === requestId && contact.id === contactId
    ));
    if (index >= 0) demoRequestClientContacts.splice(index, 1);
    return { ok: true };
  }

  if (useLocalAdminProxy()) {
    return localApi(`/request-client-contacts/${requestId}`, {
      method: "DELETE",
      body: JSON.stringify({ contactId })
    });
  }

  try {
    return await appApi(`/request-client-contacts/${requestId}`, {
      method: "DELETE",
      body: JSON.stringify({ contactId })
    });
  } catch (error) {
    if (!isServerRouteMissing(error) && !String(error.message || "").includes("request_client_contacts")) throw error;
  }

  const { error } = await supabase
    .from("request_client_contacts")
    .delete()
    .eq("id", contactId)
    .eq("request_id", requestId);
  if (error) throw error;
  return { ok: true };
}

export async function loadClients() {
  if (useLocalAdminProxy()) return localApi("/clients");
  if (useDemo()) return demoClients;

  const { data, error } = await supabase
    .from("clients")
    .select("id, name, primary_contact_name, primary_contact_email, billing_email, status, created_at")
    .order("created_at", { ascending: false });

  if (error) throw error;
  return data ?? [];
}

export async function loadClientContacts() {
  if (useDemo()) return demoTeam.filter((member) => member.role === "client");
  try {
    return await appApi("/client-contacts");
  } catch (error) {
    if (!isServerRouteMissing(error)) throw error;
  }

  const { data, error } = await supabase
    .from("profiles")
    .select("id, full_name, email, role, client_id, job_title, must_change_password")
    .eq("role", "client")
    .order("full_name", { ascending: true });

  if (error) throw error;
  return data ?? [];
}

export async function createClientContact({ clientId, fullName, email }) {
  const normalizedEmail = normalizeEmail(email);
  if (useDemo()) {
    const contact = {
      id: crypto.randomUUID(),
      full_name: fullName,
      email: normalizedEmail,
      role: "client",
      client_id: clientId,
      job_title: "Client Contact",
      must_change_password: true
    };
    demoTeam.push(contact);
    return contact;
  }
  return appApi("/client-contacts", {
    method: "POST",
    body: JSON.stringify({ clientId, fullName, email: normalizedEmail })
  });
}

export async function removeClientContact(contactId) {
  if (!contactId) throw new Error("CC contact is required.");
  if (useDemo()) {
    const index = demoTeam.findIndex((member) => member.id === contactId && member.role === "client");
    if (index >= 0) demoTeam[index].client_id = null;
    demoRequestClientContacts.splice(
      0,
      demoRequestClientContacts.length,
      ...demoRequestClientContacts.filter((contact) => contact.profile_id !== contactId)
    );
    return { ok: true };
  }

  if (useLocalAdminProxy()) {
    return localApi(`/client-contacts/${contactId}`, { method: "DELETE" });
  }

  try {
    return await appApi(`/client-contacts/${contactId}`, { method: "DELETE" });
  } catch (error) {
    if (!isServerRouteMissing(error)) throw error;
  }

  const { data: contact, error: contactError } = await supabase
    .from("profiles")
    .select("id, email, role, client_id")
    .eq("id", contactId)
    .maybeSingle();
  if (contactError) throw contactError;
  if (!contact?.id || contact.role !== "client" || !contact.client_id) {
    throw new Error("Saved CC contact was not found.");
  }

  const { error: requestContactError } = await supabase
    .from("request_client_contacts")
    .delete()
    .eq("profile_id", contactId);
  if (requestContactError) throw requestContactError;

  const { error: emailContactError } = await supabase
    .from("request_client_contacts")
    .delete()
    .eq("email", normalizeEmail(contact.email));
  if (emailContactError) throw emailContactError;

  const { error } = await supabase
    .from("profiles")
    .update({ client_id: null })
    .eq("id", contactId);
  if (error) throw error;
  return { ok: true };
}

export async function loadTeam() {
  if (useDemo()) return demoTeam;
  try {
    return await localApi("/team");
  } catch (error) {
    if (useLocalAdminProxy()) throw error;
  }

  const { data, error } = await supabase
    .from("profiles")
    .select("id, full_name, email, role, job_title, responsibilities, client_id")
    .neq("role", "client")
    .order("full_name", { ascending: true });

  if (error) throw error;
  return data ?? [];
}

export async function createClient({ name, contactName, email, billingEmail, status }) {
  const normalizedEmail = normalizeEmail(email);
  if (useLocalAdminProxy()) {
    return localApi("/clients", {
      method: "POST",
      body: JSON.stringify({ name, contactName, email: normalizedEmail, billingEmail, status })
    });
  }

  if (useDemo()) {
    const client = {
      id: crypto.randomUUID(),
      name,
      primary_contact_name: contactName,
      primary_contact_email: normalizedEmail,
      billing_email: normalizeEmail(billingEmail || normalizedEmail),
      status: status || "signed",
      created_at: new Date().toISOString()
    };
    demoClients.unshift(client);
    return client;
  }

  try {
    return await appApi("/clients", {
      method: "POST",
      body: JSON.stringify({ name, contactName, email: normalizedEmail, billingEmail, status })
    });
  } catch (error) {
    if (!String(error.message || "").includes("Server team API is not configured")) throw error;
  }

  const existing = await findClientByEmail(normalizedEmail);
  if (existing) {
    throw new Error(`Client already exists for ${normalizedEmail}. Open the existing client instead of creating another one.`);
  }

  const { data, error } = await supabase
    .from("clients")
    .insert({
      name,
      primary_contact_name: contactName,
      primary_contact_email: normalizedEmail,
      billing_email: normalizeEmail(billingEmail || normalizedEmail),
      status: status || "signed"
    })
    .select()
    .single();

  if (error) throw error;
  return data;
}

export async function updateClient(clientId, { name, contactName, email, billingEmail, status }) {
  const normalizedEmail = normalizeEmail(email);
  if (useLocalAdminProxy()) {
    return localApi(`/clients/${clientId}`, {
      method: "PUT",
      body: JSON.stringify({ name, contactName, email: normalizedEmail, billingEmail, status })
    });
  }

  if (useDemo()) {
    const duplicate = demoClients.find((item) => item.id !== clientId && normalizeEmail(item.primary_contact_email) === normalizedEmail);
    if (duplicate) throw new Error(`Client already exists for ${normalizedEmail}.`);
    const client = demoClients.find((item) => item.id === clientId);
    if (client) {
      client.name = name;
      client.primary_contact_name = contactName;
      client.primary_contact_email = normalizedEmail;
      client.billing_email = normalizeEmail(billingEmail || normalizedEmail);
      client.status = status || client.status || "signed";
    }
    return client;
  }

  const existing = await findClientByEmail(normalizedEmail);
  if (existing && existing.id !== clientId) {
    throw new Error(`Client already exists for ${normalizedEmail}. Use the existing client record.`);
  }

  const { data, error } = await supabase
    .from("clients")
    .update({
      name,
      primary_contact_name: contactName,
      primary_contact_email: normalizedEmail,
      billing_email: normalizeEmail(billingEmail || normalizedEmail),
      status: status || "signed"
    })
    .eq("id", clientId)
    .select()
    .single();

  if (error) throw error;
  return data;
}

async function findClientByEmail(email) {
  const { data, error } = await supabase
    .from("clients")
    .select("id, name, primary_contact_email")
    .ilike("primary_contact_email", normalizeEmail(email))
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return data;
}

export async function deleteClient(clientId) {
  if (useLocalAdminProxy()) {
    await localApi(`/clients/${clientId}`, { method: "DELETE" });
    return;
  }

  if (useDemo()) {
    const index = demoClients.findIndex((client) => client.id === clientId);
    if (index >= 0) demoClients.splice(index, 1);
    for (let i = demoRequests.length - 1; i >= 0; i -= 1) {
      if (demoRequests[i].client_id === clientId) demoRequests.splice(i, 1);
    }
    return;
  }

  const { error } = await supabase
    .from("clients")
    .delete()
    .eq("id", clientId);

  if (error) throw error;
}

async function nextStoredRequestNumber(clientId) {
  const { data, error } = await supabase
    .from("requests")
    .select("request_number")
    .eq("client_id", clientId);
  if (error) throw error;
  return nextGlobalRequestNumber(data ?? []);
}

export async function createRequest({ clientId, title, description, serviceType, dueDate, ownerId, status }) {
  const requestStatus = normalizeRequestStatus(status);
  if (useLocalAdminProxy()) {
    return localApi("/requests", {
      method: "POST",
      body: JSON.stringify({ clientId, title, description, serviceType, dueDate, ownerId, status: requestStatus })
    });
  }

  if (useDemo()) {
    const request = {
      id: crypto.randomUUID(),
      request_number: nextGlobalRequestNumber(demoRequests),
      client_id: clientId,
      title,
      description,
      service_type: serviceType,
      status: requestStatus,
      due_date: dueDate || null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      closed_at: null
    };
    demoRequests.unshift(request);
    return request;
  }

  const requestNumber = await nextStoredRequestNumber(clientId);
  const { data, error } = await supabase
    .from("requests")
    .insert({
      request_number: requestNumber,
      client_id: clientId,
      title,
      description,
      service_type: serviceType,
      due_date: dueDate || null,
      status: requestStatus,
      owner_id: ownerId,
      created_by: ownerId
    })
    .select()
    .single();

  if (error) {
    const message = String(error.message || "");
    if (message.includes("duplicate key") || error.code === "23505") {
      const retry = await supabase
        .from("requests")
        .insert({
          request_number: await nextStoredRequestNumber(clientId),
          client_id: clientId,
          title,
          description,
          service_type: serviceType,
          due_date: dueDate || null,
          status: requestStatus,
          owner_id: ownerId,
          created_by: ownerId
        })
        .select()
        .single();
      if (retry.error) throw retry.error;
      return retry.data;
    }
    throw error;
  }
  return data;
}

export async function setRequestAssignments(requestId, profileIds = [], assignedBy) {
  const uniqueProfileIds = Array.from(new Set((profileIds || []).filter(Boolean)));

  if (useDemo()) return;
  try {
    await localApi(`/request-assignments/${requestId}`, {
      method: "PUT",
      body: JSON.stringify({ profileIds: uniqueProfileIds, assignedBy })
    });
    return;
  } catch (error) {
    if (useLocalAdminProxy()) throw error;
  }

  const deleted = await supabase
    .from("request_assignments")
    .delete()
    .eq("request_id", requestId);
  if (deleted.error) throw deleted.error;

  if (!uniqueProfileIds.length) return;

  let rolesByProfileId = {};
  const roleLookup = await supabase
    .from("profiles")
    .select("id, role")
    .in("id", uniqueProfileIds);
  if (!roleLookup.error) {
    rolesByProfileId = Object.fromEntries((roleLookup.data ?? []).map((profile) => [profile.id, profile.role || "developer"]));
  }
  const assignmentRoleFor = (profileId) => rolesByProfileId[profileId] || "developer";

  const rows = uniqueProfileIds.map((profileId) => ({
    request_id: requestId,
    profile_id: profileId,
    user_id: profileId,
    assignment_role: assignmentRoleFor(profileId),
    assigned_by: assignedBy
  }));

  const { error } = await supabase
    .from("request_assignments")
    .insert(rows);
  if (!error) return;
  const insertMessage = String(error.message || "");
  if (!insertMessage.includes("profile_id") && !insertMessage.includes("user_id")) {
    throw error;
  }

  const profileOnlyRows = uniqueProfileIds.map((profileId) => ({
    request_id: requestId,
    profile_id: profileId,
    assignment_role: assignmentRoleFor(profileId),
    assigned_by: assignedBy
  }));
  const profileOnly = await supabase
    .from("request_assignments")
    .insert(profileOnlyRows);
  if (!profileOnly.error) return;

  if (String(profileOnly.error.message || "").includes("profile_id")) {
    const userOnlyRows = uniqueProfileIds.map((profileId) => ({
      request_id: requestId,
      user_id: profileId,
      assignment_role: assignmentRoleFor(profileId),
      assigned_by: assignedBy
    }));
    const userOnly = await supabase
      .from("request_assignments")
      .insert(userOnlyRows);
    if (userOnly.error) throw userOnly.error;
    return;
  }

  throw profileOnly.error;
}

function nextGlobalRequestNumber(requests) {
  const maxNumber = (requests || [])
    .map((request) => String(request.request_number || "").match(/^REQ-(\d+)$/i)?.[1])
    .filter(Boolean)
    .map(Number)
    .reduce((max, number) => Math.max(max, number), 0);
  return `REQ-${maxNumber + 1}`;
}

export async function updateRequest(requestId, { clientId, title, description, serviceType, dueDate, status }) {
  const requestStatus = normalizeRequestStatus(status);
  if (useLocalAdminProxy()) {
    return localApi(`/requests/${requestId}`, {
      method: "PUT",
      body: JSON.stringify({ clientId, title, description, serviceType, dueDate, status: requestStatus })
    });
  }

  if (useDemo()) {
    const request = demoRequests.find((item) => item.id === requestId);
    if (request) {
      request.client_id = clientId;
      request.title = title;
      request.description = description;
      request.service_type = serviceType;
      request.due_date = dueDate || null;
      request.status = requestStatus || request.status || "new";
      request.updated_at = new Date().toISOString();
    }
    return request;
  }

  const { data, error } = await supabase
    .from("requests")
    .update({
      client_id: clientId,
      title,
      description,
      service_type: serviceType,
      due_date: dueDate || null,
      status: requestStatus
    })
    .eq("id", requestId)
    .select()
    .single();

  if (error) throw error;
  return data;
}

export async function deleteRequest(requestId) {
  if (useLocalAdminProxy()) {
    await localApi(`/requests/${requestId}`, { method: "DELETE" });
    return;
  }

  if (useDemo()) {
    const index = demoRequests.findIndex((request) => request.id === requestId);
    if (index >= 0) demoRequests.splice(index, 1);
    demoMessages = demoMessages.filter((message) => message.request_id !== requestId);
    return;
  }

  const { error } = await supabase
    .from("requests")
    .delete()
    .eq("id", requestId);

  if (error) throw error;
}

export async function createTeamMember({ fullName, email, role, jobTitle, responsibilities }) {
  const normalizedEmail = normalizeEmail(email);

  if (!useDemo()) {
    return localApi("/team", {
      method: "POST",
      body: JSON.stringify({ fullName, email: normalizedEmail, role, jobTitle, responsibilities })
    });
  }

  if (useDemo()) {
    if (demoTeam.some((member) => normalizeEmail(member.email) === normalizedEmail)) {
      throw new Error(`User already exists for ${normalizedEmail}. Edit the existing team member instead.`);
    }
    const member = {
      id: crypto.randomUUID(),
      full_name: fullName,
      email: normalizedEmail,
      role,
      job_title: jobTitle || role,
      responsibilities: Array.isArray(responsibilities) ? responsibilities.slice(0, 3) : []
    };
    demoTeam.push(member);
    return member;
  }

  const existing = await supabase
    .from("profiles")
    .select("id")
    .eq("email", normalizedEmail)
    .maybeSingle();

  if (existing.error) throw existing.error;

  if (existing.data?.id) {
    throw new Error(`User already exists for ${normalizedEmail}. Edit the existing profile instead of creating another account.`);
  }

  throw new Error(`Invite ${normalizedEmail} in Supabase Auth first, then create or sync their public.profiles row. Frontend cannot create auth users safely.`);
}

export async function updateTeamMember(memberId, { fullName, email, role, jobTitle, responsibilities }) {
  const normalizedEmail = normalizeEmail(email);
  if (!useDemo()) {
    try {
      return await localApi(`/team/${memberId}`, {
        method: "PUT",
        body: JSON.stringify({ fullName, email: normalizedEmail, role, jobTitle, responsibilities })
      });
    } catch (error) {
      if (!isServerRouteMissing(error)) throw error;
    }
  }

  if (useDemo()) {
    const duplicate = demoTeam.find((item) => item.id !== memberId && normalizeEmail(item.email) === normalizedEmail);
    if (duplicate) throw new Error(`User already exists for ${normalizedEmail}.`);
    const member = demoTeam.find((item) => item.id === memberId);
    if (member) {
      member.full_name = fullName;
      member.email = normalizedEmail;
      member.role = role;
      member.job_title = jobTitle || role;
      member.responsibilities = Array.isArray(responsibilities) ? responsibilities.slice(0, 3) : [];
    }
    return member;
  }

  const duplicate = await supabase
    .from("profiles")
    .select("id")
    .eq("email", normalizedEmail)
    .neq("id", memberId)
    .maybeSingle();

  if (duplicate.error) throw duplicate.error;
  if (duplicate.data?.id) throw new Error(`User already exists for ${normalizedEmail}. Use the existing profile.`);

  const { data, error } = await supabase
    .from("profiles")
    .update({
      full_name: fullName,
      email: normalizedEmail,
      role,
      job_title: jobTitle || role,
      responsibilities: Array.isArray(responsibilities) ? responsibilities.slice(0, 3) : []
    })
    .eq("id", memberId)
    .select()
    .single();

  if (error) throw error;
  return data;
}

export async function deleteTeamMember(memberId) {
  if (!useDemo()) {
    try {
      await localApi(`/team/${memberId}`, { method: "DELETE" });
      return;
    } catch (error) {
      if (!isServerRouteMissing(error)) throw error;
    }
  }

  if (useDemo()) {
    const index = demoTeam.findIndex((member) => member.id === memberId);
    if (index >= 0) demoTeam.splice(index, 1);
    return;
  }

  const { error } = await supabase
    .from("profiles")
    .delete()
    .eq("id", memberId);

  if (error) throw error;
}

export async function loadMessages(requestId, { after = "", includeAttachments = true } = {}) {
  const query = new URLSearchParams({ requestId });
  if (after) query.set("after", after);
  if (!includeAttachments) query.set("includeAttachments", "false");
  if (useLocalAdminProxy()) return localApi(`/messages?${query.toString()}`);
  if (useDemo()) {
    return demoMessages
      .filter((message) => message.request_id === requestId)
      .filter((message) => !after || new Date(message.created_at || 0).getTime() >= new Date(after).getTime());
  }

  try {
    return await appApi(`/messages?${query.toString()}`);
  } catch (error) {
    if (!isServerRouteMissing(error) && !String(error.message || "").includes("Server team API is not configured")) {
      throw error;
    }
  }

  const { data, error } = await supabase
    .from("request_messages")
    .select("id, request_id, sender_id, message, message_html, is_internal, created_at, profiles(full_name, role)")
    .eq("request_id", requestId)
    .gte("created_at", after || "1970-01-01T00:00:00.000Z")
    .order("created_at", { ascending: true });

  if (error) throw error;

  const enrichedMessages = await enrichMessageProfiles(data ?? []);
  if (!includeAttachments) return enrichedMessages;
  const attachments = await loadRequestAttachments(requestId);
  return mergeMessagesAndAttachments(enrichedMessages, attachments);
}

export async function requestProtonInboundSync(requestId = "") {
  if (useDemo()) return { ok: true, requested: false, configured: false };
  const payload = requestId ? { requestId } : {};
  if (useLocalAdminProxy()) {
    return localApi("/integrations/proton/refresh", {
      method: "POST",
      body: JSON.stringify(payload)
    });
  }
  return appApi("/integrations/proton/refresh", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export async function askAiAssistant({ messages = [], context = "" } = {}) {
  const maxAttempts = 2;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 30000);
    try {
      return await appApi("/ai/chat", {
        method: "POST",
        body: JSON.stringify({ messages, context }),
        signal: controller.signal
      });
    } catch (error) {
      if (error?.name === "AbortError") {
        throw new Error("AI Assistant timed out. Please try a shorter question.");
      }
      const message = String(error?.message || "").toLowerCase();
      const transientConnectionError = error instanceof TypeError
        || message.includes("could not reach the server")
        || /server api failed: (502|503)/i.test(message);
      if (transientConnectionError && attempt < maxAttempts) {
        await new Promise((resolve) => window.setTimeout(resolve, 700));
        continue;
      }
      if (error instanceof TypeError) {
        throw new Error("AI Assistant could not reach the server after a retry. Please check the deployment and try again.");
      }
      throw error;
    } finally {
      window.clearTimeout(timeout);
    }
  }
}

export async function loadMessageSummary(requestId) {
  const query = new URLSearchParams({ requestId, summary: "true" });
  if (useLocalAdminProxy()) return localApi(`/messages?${query.toString()}`);
  if (useDemo()) {
    return demoMessages
      .filter((message) => message.request_id === requestId)
      .map(({ id, sender_id, created_at, profiles }) => ({ id, sender_id, created_at, profiles }));
  }

  try {
    return await appApi(`/messages?${query.toString()}`);
  } catch (error) {
    if (!isServerRouteMissing(error) && !String(error.message || "").includes("Server team API is not configured")) {
      throw error;
    }
  }

  const { data, error } = await supabase
    .from("request_messages")
    .select("id, sender_id, created_at, profiles(role)")
    .eq("request_id", requestId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return data ?? [];
}

async function enrichMessageProfiles(messages) {
  const missingProfileSenderIds = [...new Set(messages
    .filter((message) => message.sender_id && !message.profiles?.full_name)
    .map((message) => message.sender_id))];
  if (!missingProfileSenderIds.length) return messages;

  const { data, error } = await supabase
    .from("profiles")
    .select("id, full_name, role")
    .in("id", missingProfileSenderIds);

  if (error) return messages;
  const profileMap = Object.fromEntries((data ?? []).map((profile) => [profile.id, profile]));
  return messages.map((message) => ({
    ...message,
    profiles: message.profiles?.full_name ? message.profiles : profileMap[message.sender_id] || message.profiles
  }));
}

async function loadRequestAttachments(requestId) {
  const fieldsWithCreatedAt = "id, request_id, client_id, uploaded_by, category, bucket_name, storage_path, file_name, mime_type, file_size, created_at";
  const fieldsWithoutCreatedAt = "id, request_id, client_id, uploaded_by, category, bucket_name, storage_path, file_name, mime_type, file_size";

  let query = supabase
    .from("files")
    .select(fieldsWithCreatedAt)
    .eq("request_id", requestId)
    .eq("category", "attachment")
    .order("created_at", { ascending: true });

  let { data, error } = await query;

  if (error && String(error.message || "").includes("created_at")) {
    const fallback = await supabase
      .from("files")
      .select(fieldsWithoutCreatedAt)
      .eq("request_id", requestId)
      .eq("category", "attachment");
    data = fallback.data;
    error = fallback.error;
  }

  if (error) throw error;
  const files = data ?? [];
  if (!files.length) return [];

  const uploaderIds = [...new Set(files.map((file) => file.uploaded_by).filter(Boolean))];
  let profileMap = {};
  if (uploaderIds.length) {
    const profiles = await supabase
      .from("profiles")
      .select("id, full_name, role")
      .in("id", uploaderIds);
    if (!profiles.error) {
      profileMap = Object.fromEntries((profiles.data ?? []).map((profile) => [profile.id, profile]));
    }
  }

  return files.map((file) => ({
    ...file,
    created_at: file.created_at || null,
    profiles: profileMap[file.uploaded_by] || null
  }));
}

function mergeMessagesAndAttachments(messages, attachments) {
  const attachmentNames = new Set(attachments.map((file) => String(file.file_name || "").trim().toLowerCase()));
  const visibleMessages = messages.filter((message) => {
    const match = String(message.message || "").match(/^Attachment uploaded:\s*(.+)$/i);
    return !match || !attachmentNames.has(match[1].trim().toLowerCase());
  });
  const pairedAttachmentIds = new Set();

  attachments.forEach((file) => {
    const fileTime = new Date(file.created_at || 0).getTime();
    if (!fileTime) return;
    const matchingMessage = [...visibleMessages].reverse().find((message) => (
      message.sender_id === file.uploaded_by
      && !message.attachment
      && String(message.message || "").trim()
      && Math.abs(fileTime - new Date(message.created_at || 0).getTime()) <= 30000
    ));
    if (matchingMessage) {
      matchingMessage.attachment = file;
      pairedAttachmentIds.add(file.id);
    }
  });

  const attachmentMessages = attachments.filter((file) => !pairedAttachmentIds.has(file.id)).map((file) => ({
    id: `attachment-${file.id}`,
    request_id: file.request_id,
    sender_id: file.uploaded_by,
    message: "Attachment",
    is_internal: false,
    created_at: file.created_at || new Date().toISOString(),
    profiles: file.profiles || { full_name: "Team member", role: "developer" },
    attachment: file
  }));

  return [...visibleMessages, ...attachmentMessages].sort((left, right) => (
    new Date(left.created_at || 0).getTime() - new Date(right.created_at || 0).getTime()
  ));
}

export async function createMessage(requestId, senderId, message, { html = "", notify = true, excludeEmails = [] } = {}) {
  if (useLocalAdminProxy()) {
    return localApi("/messages", {
      method: "POST",
      body: JSON.stringify({ requestId, senderId, message, html, notify, excludeEmails })
    });
  }

  if (useDemo()) {
    const senderProfile = demoTeam.find((member) => member.id === senderId) || (senderId === demoAdminProfile.id ? demoAdminProfile : demoProfile);
    demoMessages.push({
      id: crypto.randomUUID(),
      request_id: requestId,
      sender_id: senderId,
      message,
      message_html: html,
      is_internal: false,
      created_at: new Date().toISOString(),
      profiles: { full_name: senderProfile.full_name, role: senderProfile.role }
    });
    return;
  }

  return appApi("/messages", {
    method: "POST",
    body: JSON.stringify({ requestId, senderId, message, html, notify, excludeEmails })
  });
}

export async function uploadRequestAttachment({ request, profile, file }) {
  if (useLocalAdminProxy()) {
    await localApi("/attachments", {
      method: "POST",
      body: JSON.stringify({
        requestId: request.id,
        clientId: request.client_id,
        senderId: profile.id,
        fileName: file.name,
        mimeType: file.type || "application/octet-stream",
        fileSize: file.size,
        base64: await fileToBase64(file)
      })
    });
    return;
  }

  if (useDemo()) {
    demoMessages.push({
      id: crypto.randomUUID(),
      request_id: request.id,
      sender_id: profile.id,
      message: `Attachment uploaded: ${file.name}`,
      is_internal: false,
      created_at: new Date().toISOString(),
      profiles: { full_name: profile.full_name, role: profile.role }
    });
    return;
  }

  const safeFileName = file.name.replace(/[^a-zA-Z0-9._-]/g, "-");
  const storagePath = `${request.client_id}/${request.id}/${Date.now()}-${safeFileName}`;

  const upload = await supabase.storage
    .from("request-attachments")
    .upload(storagePath, file, {
      cacheControl: "3600",
      upsert: false
    });

  if (upload.error) throw upload.error;

  const { error } = await supabase.from("files").insert({
    request_id: request.id,
    client_id: request.client_id,
    uploaded_by: profile.id,
    category: "attachment",
    bucket_name: "request-attachments",
    storage_path: storagePath,
    file_name: file.name,
    mime_type: file.type || null,
    file_size: file.size
  });

  if (error) throw error;
}

export async function uploadSignatureDocumentFile({ request, file, documentKind = "uploaded" }) {
  if (!request?.id || !request?.client_id || !file) {
    throw new Error("Choose a Word document before continuing.");
  }

  const fileName = String(file.name || "proposal.docx");
  const extension = fileName.toLowerCase().split(".").pop();
  if (!["doc", "docx"].includes(extension)) {
    throw new Error("Upload a Microsoft Word document (.doc or .docx).");
  }
  if (file.size > 25 * 1024 * 1024) {
    throw new Error("The Word document must be 25 MB or smaller.");
  }

  if (useDemo()) {
    return {
      bucketName: "demo",
      storagePath: "",
      fileName,
      mimeType: file.type || "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      fileSize: file.size,
      documentKind,
      previewUrl: URL.createObjectURL(file)
    };
  }

  if (useLocalAdminProxy()) {
    return localApi("/signature-document-upload", {
      method: "POST",
      body: JSON.stringify({
        requestId: request.id,
        clientId: request.client_id,
        fileName,
        mimeType: file.type || "application/octet-stream",
        fileSize: file.size,
        documentKind,
        base64: await fileToBase64(file)
      })
    });
  }

  const safeFileName = fileName.replace(/[^a-zA-Z0-9._-]/g, "-");
  const storagePath = `${request.client_id}/${request.id}/signature-documents/${Date.now()}-${safeFileName}`;
  const upload = await supabase.storage
    .from("request-attachments")
    .upload(storagePath, file, {
      cacheControl: "3600",
      upsert: false
    });

  if (upload.error) throw upload.error;
  return {
    bucketName: "request-attachments",
    storagePath,
    fileName,
    mimeType: file.type || "application/octet-stream",
    fileSize: file.size,
    documentKind
  };
}

export async function loadSignatureDocuments() {
  if (useLocalAdminProxy()) return localApi("/signature-documents");
  if (useDemo()) return demoSignatureDocuments;
  return appApi("/signature-documents");
}

export async function createSignatureDocument({
  request,
  profile,
  recipients = [],
  title,
  agreementText,
  uploadedFile = null,
  requiresSignature = true
}) {
  if (useDemo()) {
    const document = {
      id: crypto.randomUUID(),
      request_id: request.id,
      uploaded_by: profile.id,
      title: title || "Service Agreement",
      status: "sent",
      file_name: uploadedFile?.fileName || `${(title || "Service Agreement").replace(/[^a-zA-Z0-9._-]/g, "-")}.html`,
      mime_type: uploadedFile?.mimeType || "text/html",
      file_size: uploadedFile?.fileSize || 0,
      document_url: uploadedFile?.previewUrl || null,
      sent_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
      agreement: { title, agreementText },
      proposal_approved: false,
      recipients: recipients.map((recipient, index) => {
        const signingToken = `demo-${crypto.randomUUID()}`;
        return {
          id: crypto.randomUUID(),
          name: recipient.name,
          email: recipient.email,
          role: requiresSignature && (recipient.role === "signer" || index === 0) ? "signer" : "viewer",
          status: "sent",
          signing_token: signingToken,
          signing_url: `${publicAppOrigin()}/?sign=${signingToken}`
        };
      })
    };
    let demoDocumentKind = "proposal";
    try {
      const parsedAgreement = JSON.parse(String(agreementText || ""));
      demoDocumentKind = parsedAgreement?.documentKind === "mnda" || parsedAgreement?.kind === "accessible_mnda_v1"
        ? "mnda"
        : parsedAgreement?.documentKind === "uploaded-mnda" || parsedAgreement?.kind === "uploaded_mnda_v1"
          ? "uploaded-mnda"
          : parsedAgreement?.documentKind === "uploaded" || parsedAgreement?.kind === "uploaded_document_v1"
            ? "uploaded"
          : "proposal";
    } catch {
      demoDocumentKind = "proposal";
    }
    const demoDocumentLabel = demoDocumentKind === "mnda"
      ? "MNDA"
      : demoDocumentKind === "uploaded-mnda"
        ? "Uploaded MNDA"
        : demoDocumentKind === "uploaded" ? "Uploaded proposal" : "Proposal";
    demoSignatureDocuments.unshift(document);
    demoMessages.push({
      id: crypto.randomUUID(),
      request_id: request.id,
      sender_id: profile.id,
        message: `${requiresSignature ? `${demoDocumentLabel} ready for review` : `${demoDocumentLabel} shared`}: ${document.title}.\nOpen ${demoDocumentLabel.toLowerCase()}: ${document.recipients[0]?.signing_url || ""}`,
      is_internal: false,
      created_at: new Date().toISOString(),
      profiles: { full_name: profile.full_name, role: profile.role }
    });
    return document;
  }

  return appApi("/signature-documents", {
    method: "POST",
    body: JSON.stringify({
      requestId: request.id,
      title,
      agreementText,
      ...(uploadedFile ? {
        documentKind: uploadedFile.documentKind || "uploaded",
        bucketName: uploadedFile.bucketName,
        storagePath: uploadedFile.storagePath,
        fileName: uploadedFile.fileName,
        mimeType: uploadedFile.mimeType,
        fileSize: uploadedFile.fileSize
      } : {}),
      recipients,
      requiresSignature
    })
  });
}

export async function loadSignatureByToken(token) {
  if (useDemo()) {
    return {
      document: { title: "Demo Agreement", status: "sent" },
      agreement: {
        title: "Demo Agreement",
        agreementText: "Accessibility Services Agreement\n\nProject Overview\nAccessible.org will provide accessibility services for the selected client and request.\n\nKey Terms\nBy signing, the recipient confirms they are authorized to accept this agreement and agrees to the terms shown on this page."
      },
      recipient: { name: "Demo Signer", email: "demo@example.com", status: "viewed" },
      recipients: [{ name: "Demo Signer", email: "demo@example.com", status: "viewed" }],
      events: [],
      proposalApproved: demoProposalApprovals.has(token)
    };
  }
  const { data } = await supabase.auth.getSession();
  const accessToken = data?.session?.access_token;
  const response = await fetch(`/api/signatures/${encodeURIComponent(token)}`, {
    cache: "no-store",
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {}
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload?.error || `Signature link failed: ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return payload;
}

export async function signSignatureRecipient(token, signatureFields) {
  if (useDemo()) {
    if (signatureFields && typeof signatureFields === "object" && signatureFields.action === "approve") {
      demoProposalApprovals.add(token);
      demoSignatureDocuments.forEach((document) => {
        if ((document.recipients || []).some((recipient) => recipient.signing_token === token)) {
          document.proposal_approved = true;
        }
      });
      return { approved: true };
    }
    const signedDocument = demoSignatureDocuments.find((document) => (
      (document.recipients || []).some((recipient) => recipient.signing_token === token)
    ));
    const signedRecipient = signedDocument?.recipients?.find((recipient) => recipient.signing_token === token);
    if (signedRecipient) signedRecipient.status = "signed";
    if (signedDocument) {
      signedDocument.status = "completed";
      signedDocument.completed_at = new Date().toISOString();
      demoMessages.push({
        id: crypto.randomUUID(),
        request_id: signedDocument.request_id,
        sender_id: demoIds.userId,
        message: `Agreement signed by ${signedRecipient?.name || "client"}: ${signedDocument.title}. Signed at: ${signedDocument.completed_at}. The signed agreement is ready to download.`,
        is_internal: false,
        created_at: new Date().toISOString(),
        profiles: { full_name: signedRecipient?.name || "Client", role: "client" }
      });
    }
    return { signed: true, completed: true };
  }
  const body = typeof signatureFields === "string"
    ? { typedSignature: signatureFields }
    : { ...(signatureFields || {}) };
  const { data } = await supabase.auth.getSession();
  const accessToken = data?.session?.access_token;
  const response = await fetch(`/api/signatures/${encodeURIComponent(token)}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {})
    },
    body: JSON.stringify(body)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error || `Signature failed: ${response.status}`);
  return payload;
}

export async function loadDeliverables(requestId) {
  if (useLocalAdminProxy()) return localApi(`/deliverables?requestId=${encodeURIComponent(requestId)}`);
  if (useDemo()) return demoDeliverables.filter((deliverable) => deliverable.request_id === requestId);

  const { data, error } = await supabase
    .from("deliverables")
    .select("id, request_id, title, version, status, sent_at, created_at, files(id, bucket_name, storage_path, file_name)")
    .eq("request_id", requestId)
    .order("created_at", { ascending: false });

  if (error) throw error;
  return data ?? [];
}

export async function loadClosedRequests() {
  if (useLocalAdminProxy()) return localApi("/requests?closed=1");
  if (useDemo()) return demoHistory;

  const { data, error } = await supabase
    .from("requests")
    .select("id, request_number, client_id, title, description, service_type, status, closed_at, created_at")
    .eq("status", "closed")
    .order("closed_at", { ascending: false, nullsFirst: false });

  if (error) throw error;
  return data ?? [];
}

export async function createSignedDownload(file) {
  if (useLocalAdminProxy()) {
    const data = await localApi("/signed-download", {
      method: "POST",
      body: JSON.stringify({
        bucketName: file.bucket_name,
        storagePath: file.storage_path
      })
    });
    return data.signedUrl;
  }

  if (useDemo()) {
    const blob = new Blob([`Demo download for ${file.file_name}`], { type: "text/plain" });
    return URL.createObjectURL(blob);
  }

  const { data, error } = await supabase.storage
    .from(file.bucket_name)
    .createSignedUrl(file.storage_path, 60);

  if (error) throw error;
  return data.signedUrl;
}
