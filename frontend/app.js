import { z } from "zod";
import { io as createSocket } from "socket.io-client";
import "./style.css";

const taskSchema = z
  .object({
    title: z.string().trim().min(3, "Add at least 3 characters to the title.").max(80, "Keep the title under 80 characters."),
    description: z.string().trim().max(240, "Keep the description under 240 characters."),
    priority: z.enum(["Low", "Medium", "High"]),
    assignedTo: z.string(),
    dueDate: z.string().refine((value) => {
      if (value === "") return true;
      const date = new Date(`${value}T00:00:00.000Z`);
      return Number.isFinite(date.getTime())
        && date.toISOString().slice(0, 10) === value
        && value >= new Date().toISOString().slice(0, 10);
    }, "Choose today or a future date."),
  })
  .strict();

const userSchema = z
  .object({
    name: z.string().trim().min(1, "Enter a name.").max(80, "Keep the name under 80 characters."),
    email: z.string().trim().email("Enter a valid email address.").max(254, "Keep the email under 254 characters."),
    role: z.enum(["Admin", "Member"]),
    password: z.string().optional(),
  })
  .strict();

const taskResponseSchema = z.object({
  _id: z.string(),
  title: z.string(),
  description: z.string(),
  priority: z.enum(["Low", "Medium", "High"]),
  dueDate: z.union([z.string(), z.null()]),
  status: z.enum(["To do", "In progress", "Done"]),
  assignedTo: z.union([
    z.string(),
    z.object({ _id: z.string(), name: z.string(), email: z.string() }),
    z.null(),
  ]),
  attachments: z.array(z.object({
    _id: z.string(),
    url: z.string().url().refine((value) => value.startsWith("https://")),
    originalName: z.string(),
    contentType: z.string(),
    size: z.number().int().positive(),
  })),
});
const userResponseSchema = z.object({
  _id: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.enum(["Admin", "Member"]),
});
const authUserSchema = userResponseSchema;
const activityResponseSchema = z.object({
  _id: z.string(),
  actorName: z.string(),
  action: z.string(),
  target: z.string(),
  createdAt: z.string(),
});
const chatMessageResponseSchema = z.object({
  _id: z.string(),
  author: z.string(),
  authorName: z.string(),
  text: z.string().min(1).max(1000),
  createdAt: z.string(),
});

const externalTodosSchema = z.array(
  z.object({
    id: z.number().int().positive(),
    title: z.string().trim().min(1).max(200),
    completed: z.boolean(),
  }),
).max(20);

const app = document.querySelector("#app");
let tasks = [];
let users = [];
let tasksLoaded = false;
let editingTaskId = null;
let editingUserId = null;
let currentUser = null;
let realtimeSocket = null;
let activityItems = [];
let chatMessages = [];
let notificationItems = [];
let unreadNotifications = 0;
const apiBaseUrl = (import.meta.env.VITE_API_BASE_URL || "http://localhost:3000/api").replace(/\/+$/, "");
const configuredAnalyticsEndpoint = import.meta.env.VITE_ANALYTICS_ENDPOINT
  || "https://jsonplaceholder.typicode.com/todos?_limit=20";
let analyticsEndpoint = "https://jsonplaceholder.typicode.com/todos?_limit=20";
try {
  const endpointUrl = new URL(configuredAnalyticsEndpoint);
  if (endpointUrl.protocol === "https:") {
    analyticsEndpoint = endpointUrl.toString();
  }
} catch {
  // Keep the safe default endpoint when an invalid URL is configured.
}
let analyticsLoaded = false;

async function apiRequest(path, { method = "GET", body } = {}) {
  const headers = { Accept: "application/json" };
  const isFormData = body instanceof FormData;
  if (body !== undefined && !isFormData) headers["Content-Type"] = "application/json";
  const response = await fetch(`${apiBaseUrl}${path}`, {
    method,
    credentials: "include",
    headers,
    body: body === undefined ? undefined : isFormData ? body : JSON.stringify(body),
  });
  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      throw new Error("The API returned an invalid response.");
    }
  }
  if (!response.ok) {
    const error = new Error(payload?.error?.message || `The API request failed with HTTP ${response.status}.`);
    error.status = response.status;
    throw error;
  }
  return payload;
}

async function uploadTaskAttachments(taskId, files) {
  for (const file of files) {
    const formData = new FormData();
    formData.append("attachment", file);
    const result = taskResponseSchema.safeParse(await apiRequest(
      `/tasks/${encodeURIComponent(taskId)}/attachments`,
      { method: "POST", body: formData },
    ));
    if (!result.success) throw new Error("The API returned an uploaded task in an unexpected format.");
    tasks = tasks.map((task) => task._id === taskId ? result.data : task);
    renderTasks();
  }
}

function setStatusMessage(selector, message, tone = "neutral") {
  const element = document.querySelector(selector);
  if (!element) return;
  const tones = {
    neutral: "text-slate-500",
    success: "text-emerald-700",
    error: "text-rose-700",
  };
  element.textContent = message;
  element.classList.remove("text-slate-500", "text-emerald-700", "text-rose-700");
  element.classList.add(tones[tone]);
}

const icon = (name, className = "h-5 w-5") => {
  const paths = {
    grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    chart: '<path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-5 5"/>',
    settings: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="8" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="10" cy="18" r="2"/>',
    bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 11h18"/>',
    sparkle: '<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z"/><path d="m19 14 .9 2.1L22 17l-2.1.9L19 20l-.9-2.1L16 17l2.1-.9L19 14Z"/>',
  };
  return `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
};

function renderBanner() {
  const configuredMessage = import.meta.env.VITE_SYSTEM_BANNER_MESSAGE;
  const message = configuredMessage === undefined
    ? "All systems operational. Your workspace is ready."
    : configuredMessage.trim();
  const tone = ["info", "success", "warning"].includes(import.meta.env.VITE_SYSTEM_BANNER_TONE)
    ? import.meta.env.VITE_SYSTEM_BANNER_TONE
    : "info";
  if (!message) return "";

  const toneClasses = {
    info: "border-indigo-100 bg-indigo-50 text-indigo-900",
    success: "border-emerald-100 bg-emerald-50 text-emerald-900",
    warning: "border-amber-100 bg-amber-50 text-amber-900",
  };

  return `
    <div class="system-banner flex items-center justify-between gap-3 border-b px-5 py-3 text-sm ${toneClasses[tone]}" role="status">
      <div class="flex items-center gap-2">${icon("sparkle", "h-4 w-4 shrink-0")}<span>${escapeHtml(message)}</span></div>
      <button class="banner-dismiss rounded p-1 opacity-70 hover:opacity-100" type="button" aria-label="Dismiss system message">×</button>
    </div>`;
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function taskCard(task) {
  const priorityClass = {
    High: "bg-rose-50 text-rose-700",
    Medium: "bg-amber-50 text-amber-700",
    Low: "bg-slate-100 text-slate-600",
  }[task.priority];
  const statusClass = task.status === "Done" ? "text-emerald-700" : "text-slate-500";

  const card = document.createElement("article");
  card.className = "rounded-xl border border-slate-200 bg-white p-4 shadow-sm";

  const title = document.createElement("h3");
  title.className = "font-semibold text-slate-900";
  title.textContent = task.title;

  const description = document.createElement("p");
  description.className = "mt-1 text-sm leading-6 text-slate-500";
  description.textContent = task.description || "No description added.";

  const attachments = document.createElement("div");
  attachments.className = "mt-3 flex flex-wrap gap-2";
  for (const attachment of task.attachments) {
    const link = document.createElement("a");
    link.className = "rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-50";
    link.href = attachment.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = attachment.originalName;
    attachments.append(link);
  }

  const metadata = document.createElement("div");
  metadata.className = "mt-4 flex flex-wrap items-center gap-2";
  const priority = document.createElement("span");
  priority.className = `rounded-full px-2.5 py-1 text-xs font-medium ${priorityClass}`;
  priority.textContent = `${task.priority} priority`;
  const statusText = document.createElement("span");
  statusText.className = `text-xs ${statusClass}`;
  statusText.textContent = task.status;
  metadata.append(priority, statusText);
  if (task.dueDate) {
    const dueDate = document.createElement("span");
    dueDate.className = "ml-auto flex items-center gap-1 text-xs text-slate-500";
    dueDate.innerHTML = `${icon("calendar", "h-3.5 w-3.5")}${escapeHtml(formatDate(task.dueDate))}`;
    metadata.append(dueDate);
  }

  const assignedUser = typeof task.assignedTo === "object" && task.assignedTo
    ? task.assignedTo
    : users.find((user) => user._id === task.assignedTo);
  if (assignedUser) {
    const assignee = document.createElement("span");
    assignee.className = "w-full text-xs text-slate-500";
    assignee.textContent = `Assigned to ${assignedUser.name}`;
    metadata.append(assignee);
  }

  const actions = document.createElement("div");
  actions.className = "mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3";
  const statusSelect = document.createElement("select");
  statusSelect.className = "form-control min-w-32 flex-1 text-sm";
  statusSelect.setAttribute("aria-label", `Status for ${task.title}`);
  for (const value of ["To do", "In progress", "Done"]) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = value;
    option.selected = task.status === value;
    statusSelect.append(option);
  }
  statusSelect.addEventListener("change", async () => {
    const previousStatus = task.status;
    statusSelect.disabled = true;
    try {
      await updateTask(task._id, { status: statusSelect.value });
      setStatusMessage("#task-status", "Task status updated.", "success");
    } catch (error) {
      statusSelect.value = previousStatus;
      setStatusMessage("#task-status", `Unable to update task: ${error.message}`, "error");
    } finally {
      statusSelect.disabled = false;
    }
  });

  const editButton = document.createElement("button");
  editButton.className = "rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50";
  editButton.type = "button";
  editButton.textContent = "Edit";
  editButton.addEventListener("click", () => beginTaskEdit(task));

  const deleteButton = document.createElement("button");
  deleteButton.className = "rounded-lg border border-rose-200 px-3 py-2 text-sm font-medium text-rose-700 hover:bg-rose-50";
  deleteButton.type = "button";
  deleteButton.textContent = "Delete";
  deleteButton.addEventListener("click", () => removeTask(task));
  actions.append(statusSelect, editButton, deleteButton);
  card.append(title, description);
  if (task.attachments.length) card.append(attachments);
  card.append(metadata, actions);
  return card;
}

function formatDate(value) {
  const dateOnly = value.slice(0, 10);
  return new Intl.DateTimeFormat("en", { month: "short", day: "numeric" }).format(new Date(`${dateOnly}T00:00:00`));
}

function renderTasks() {
  const taskList = document.querySelector("#task-list");
  const count = document.querySelector("#task-count");
  if (!taskList || !count) return;
  taskList.replaceChildren(...tasks.map(taskCard));
  if (tasksLoaded && tasks.length === 0) {
    const emptyState = document.createElement("p");
    emptyState.className = "rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500";
    emptyState.textContent = "No tasks yet. Create your first task to get started.";
    taskList.append(emptyState);
  }
  count.textContent = `${tasks.length} tasks`;
}

function renderOverview() {
  const completed = tasks.filter((task) => task.status === "Done").length;
  const inProgress = tasks.filter((task) => task.status === "In progress").length;
  const summary = document.querySelector("#overview-summary");
  if (!summary) return;
  summary.innerHTML = `
    <article class="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <p class="text-sm text-slate-500">Total tasks</p><p class="mt-2 text-3xl font-semibold">${tasks.length}</p>
    </article>
    <article class="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <p class="text-sm text-slate-500">In progress</p><p class="mt-2 text-3xl font-semibold text-indigo-600">${inProgress}</p>
    </article>
    <article class="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <p class="text-sm text-slate-500">Completed</p><p class="mt-2 text-3xl font-semibold text-emerald-600">${completed}</p>
    </article>`;
}

function renderAssigneeOptions(selectedId = document.querySelector("#assignedTo")?.value || "") {
  const select = document.querySelector("#assignedTo");
  if (!select) return;
  select.replaceChildren(new Option("Unassigned", ""));
  for (const user of users) {
    select.add(new Option(`${user.name} (${user.email})`, user._id));
  }
  select.value = users.some((user) => user._id === selectedId) ? selectedId : "";
}

async function loadTasks() {
  setStatusMessage("#task-status", "Loading tasks from the API...");
  try {
    const result = taskResponseSchema.array().safeParse(await apiRequest("/tasks"));
    if (!result.success) throw new Error("The API returned tasks in an unexpected format.");
    tasks = result.data;
    tasksLoaded = true;
    renderTasks();
    renderOverview();
    setStatusMessage("#task-status", `${tasks.length} tasks loaded.`, "success");
  } catch (error) {
    setStatusMessage("#task-status", `Unable to load tasks: ${error.message}`, "error");
  }
}

async function updateTask(id, changes) {
  const result = taskResponseSchema.safeParse(await apiRequest(`/tasks/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: changes,
  }));
  if (!result.success) throw new Error("The API returned an updated task in an unexpected format.");
  tasks = tasks.map((task) => task._id === id ? result.data : task);
  renderTasks();
  renderOverview();
  return result.data;
}

async function removeTask(task) {
  if (!window.confirm(`Delete "${task.title}"? This cannot be undone.`)) return;
  try {
    await apiRequest(`/tasks/${encodeURIComponent(task._id)}`, { method: "DELETE" });
    tasks = tasks.filter((item) => item._id !== task._id);
    renderTasks();
    renderOverview();
    setStatusMessage("#task-status", "Task deleted.", "success");
  } catch (error) {
    setStatusMessage("#task-status", `Unable to delete task: ${error.message}`, "error");
  }
}

function beginTaskEdit(task) {
  editingTaskId = task._id;
  document.querySelector("#attachments").value = "";
  document.querySelector("#title").value = task.title;
  document.querySelector("#description").value = task.description;
  document.querySelector("#priority").value = task.priority;
  document.querySelector("#dueDate").value = task.dueDate ? task.dueDate.slice(0, 10) : "";
  const assignedToId = typeof task.assignedTo === "object" && task.assignedTo
    ? task.assignedTo._id
    : task.assignedTo || "";
  renderAssigneeOptions(assignedToId);
  document.querySelector("#task-form-heading").textContent = "Edit task";
  document.querySelector("#task-form-description").textContent = "Update the task details.";
  document.querySelector("#task-submit-label").textContent = "Save changes";
  document.querySelector("#cancel-task-edit").classList.remove("hidden");
  document.querySelector("#form-success").textContent = "";
  document.querySelector("#task-form").scrollIntoView({ behavior: "smooth", block: "center" });
}

function resetTaskForm() {
  editingTaskId = null;
  document.querySelector("#task-form").reset();
  renderAssigneeOptions();
  document.querySelector("#task-form-heading").textContent = "Create a task";
  document.querySelector("#task-form-description").textContent = "Add a task to your workspace.";
  document.querySelector("#task-submit-label").textContent = "Add task";
  document.querySelector("#cancel-task-edit").classList.add("hidden");
  document.querySelectorAll("#task-form .field-error").forEach((element) => { element.textContent = ""; });
}

function renderUsers() {
  const list = document.querySelector("#user-list");
  const count = document.querySelector("#user-count");
  if (!list || !count) return;
  list.replaceChildren();
  count.textContent = `${users.length} ${users.length === 1 ? "person" : "people"}`;
  if (!users.length) {
    const emptyState = document.createElement("p");
    emptyState.className = "text-sm text-slate-500";
    emptyState.textContent = "No users yet. Add a person to assign tasks.";
    list.append(emptyState);
    return;
  }

  for (const user of users) {
    const row = document.createElement("div");
    row.className = "flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 p-3";
    const details = document.createElement("div");
    const name = document.createElement("p");
    name.className = "font-medium text-slate-800";
    name.textContent = user.name;
    const email = document.createElement("p");
    email.className = "text-sm text-slate-500";
    email.textContent = user.email;
    const role = document.createElement("p");
    role.className = "mt-1 text-xs font-medium text-indigo-700";
    role.textContent = user.role;
    details.append(name, email, role);

    const actions = document.createElement("div");
    actions.className = "flex gap-2";
    const edit = document.createElement("button");
    edit.className = "rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50";
    edit.type = "button";
    edit.textContent = "Edit";
    edit.addEventListener("click", () => beginUserEdit(user));
    const remove = document.createElement("button");
    remove.className = "rounded-lg border border-rose-200 px-3 py-1.5 text-sm text-rose-700 hover:bg-rose-50";
    remove.type = "button";
    remove.textContent = "Delete";
    remove.addEventListener("click", () => removeUser(user));
    actions.append(edit, remove);
    row.append(details, actions);
    list.append(row);
  }
}

function formatRelativeTime(value) {
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return "just now";
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Intl.DateTimeFormat("en", { month: "short", day: "numeric" }).format(new Date(timestamp));
}

function renderActivity() {
  const list = document.querySelector("#activity-list");
  if (!list) return;
  list.replaceChildren();
  if (!activityItems.length) {
    const empty = document.createElement("p");
    empty.className = "rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500";
    empty.textContent = "Workspace updates will show up here.";
    list.append(empty);
    return;
  }
  for (const item of activityItems) {
    const row = document.createElement("article");
    row.className = "flex gap-3 border-b border-slate-100 py-4 last:border-0";
    const avatar = document.createElement("span");
    avatar.className = "grid h-9 w-9 shrink-0 place-items-center rounded-full bg-indigo-50 text-xs font-semibold text-indigo-700";
    avatar.textContent = item.actorName.split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() || "").join("");
    const details = document.createElement("div");
    details.className = "min-w-0 flex-1";
    const summary = document.createElement("p");
    summary.className = "break-words text-sm text-slate-700";
    const actor = document.createElement("span");
    actor.className = "font-medium text-slate-900";
    actor.textContent = item.actorName;
    const action = document.createTextNode(` ${item.action} `);
    const target = document.createElement("span");
    target.className = "font-medium text-slate-800";
    target.textContent = item.target;
    summary.append(actor, action, target);
    const time = document.createElement("time");
    time.className = "mt-1 block text-xs text-slate-400";
    time.dateTime = item.createdAt;
    time.textContent = formatRelativeTime(item.createdAt);
    details.append(summary, time);
    row.append(avatar, details);
    list.append(row);
  }
}

function renderChat() {
  const list = document.querySelector("#chat-messages");
  if (!list) return;
  list.replaceChildren();
  if (!chatMessages.length) {
    const empty = document.createElement("p");
    empty.className = "py-8 text-center text-sm text-slate-500";
    empty.textContent = "No messages yet. Start the conversation.";
    list.append(empty);
    return;
  }
  for (const message of chatMessages) {
    const ownMessage = message.author === currentUser?._id;
    const row = document.createElement("div");
    row.className = `flex ${ownMessage ? "justify-end" : "justify-start"}`;
    const bubble = document.createElement("article");
    bubble.className = `max-w-[85%] rounded-2xl px-3.5 py-2.5 ${ownMessage ? "rounded-br-sm bg-indigo-600 text-white" : "rounded-bl-sm bg-slate-100 text-slate-800"}`;
    if (!ownMessage) {
      const author = document.createElement("p");
      author.className = "mb-1 text-xs font-semibold text-indigo-700";
      author.textContent = message.authorName;
      bubble.append(author);
    }
    const text = document.createElement("p");
    text.className = "whitespace-pre-wrap break-words text-sm";
    text.textContent = message.text;
    const time = document.createElement("time");
    time.className = `mt-1 block text-right text-[11px] ${ownMessage ? "text-indigo-100" : "text-slate-400"}`;
    time.dateTime = message.createdAt;
    time.textContent = formatRelativeTime(message.createdAt);
    bubble.append(text, time);
    row.append(bubble);
    list.append(row);
  }
  list.scrollTop = list.scrollHeight;
}

function renderNotifications() {
  const badge = document.querySelector("#notification-count");
  const list = document.querySelector("#notification-list");
  if (!badge || !list) return;
  badge.textContent = unreadNotifications > 9 ? "9+" : String(unreadNotifications);
  badge.classList.toggle("hidden", unreadNotifications === 0);
  list.replaceChildren();
  if (!notificationItems.length) {
    const empty = document.createElement("p");
    empty.className = "p-4 text-sm text-slate-500";
    empty.textContent = "You’re all caught up.";
    list.append(empty);
    return;
  }
  for (const item of notificationItems.slice(0, 8)) {
    const row = document.createElement("div");
    row.className = "border-b border-slate-100 px-4 py-3 last:border-0";
    const message = document.createElement("p");
    message.className = "text-sm text-slate-700";
    message.textContent = item.message;
    const time = document.createElement("time");
    time.className = "mt-1 block text-xs text-slate-400";
    time.dateTime = item.createdAt;
    time.textContent = formatRelativeTime(item.createdAt);
    row.append(message, time);
    list.append(row);
  }
}

function addActivity(item) {
  if (activityItems.some((current) => current._id === item._id)) return;
  activityItems = [item, ...activityItems].slice(0, 50);
  renderActivity();
  if (notificationsSetting.checked && item.actorName !== currentUser?.name) {
    notificationItems = [{ message: `${item.actorName} ${item.action} ${item.target}`, createdAt: item.createdAt }, ...notificationItems].slice(0, 8);
    unreadNotifications += 1;
    renderNotifications();
  }
}

function addChatMessage(message) {
  if (chatMessages.some((current) => current._id === message._id)) return;
  chatMessages = [...chatMessages, message].slice(-50);
  renderChat();
  if (notificationsSetting.checked && message.author !== currentUser?._id) {
    notificationItems = [{ message: `${message.authorName}: ${message.text}`, createdAt: message.createdAt }, ...notificationItems].slice(0, 8);
    unreadNotifications += 1;
    renderNotifications();
  }
}

async function loadWorkspaceActivity() {
  try {
    const [activityResult, messageResult] = await Promise.all([
      apiRequest("/workspace/activity"),
      apiRequest("/workspace/chat/messages"),
    ]);
    const activity = activityResponseSchema.array().safeParse(activityResult);
    const messages = chatMessageResponseSchema.array().safeParse(messageResult);
    if (!activity.success || !messages.success) throw new Error("The API returned workspace updates in an unexpected format.");
    activityItems = [...new Map([...activity.data, ...activityItems].map((item) => [item._id, item])).values()]
      .sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt))
      .slice(0, 50);
    chatMessages = [...new Map([...messages.data, ...chatMessages].map((item) => [item._id, item])).values()]
      .sort((left, right) => new Date(left.createdAt) - new Date(right.createdAt))
      .slice(-50);
    renderActivity();
    renderChat();
  } catch (error) {
    setStatusMessage("#realtime-status", `Unable to load workspace updates: ${error.message}`, "error");
  }
}

function connectRealtime() {
  realtimeSocket?.disconnect();
  realtimeSocket = createSocket(new URL(apiBaseUrl, window.location.origin).origin, { withCredentials: true });
  realtimeSocket.on("connect", () => {
    setStatusMessage("#realtime-status", "Live updates connected.", "success");
  });
  realtimeSocket.on("connect_error", (error) => {
    setStatusMessage("#realtime-status", `Live updates unavailable: ${error.message}`, "error");
  });
  realtimeSocket.on("activity:new", (item) => {
    const result = activityResponseSchema.safeParse(item);
    if (result.success) addActivity(result.data);
  });
  realtimeSocket.on("chat:message", (message) => {
    const result = chatMessageResponseSchema.safeParse(message);
    if (result.success) addChatMessage(result.data);
  });
}

async function loadUsers() {
  setStatusMessage("#user-status", "Loading users from the API...");
  try {
    const result = userResponseSchema.array().safeParse(await apiRequest("/users"));
    if (!result.success) throw new Error("The API returned users in an unexpected format.");
    users = result.data;
    renderUsers();
    renderAssigneeOptions();
    setStatusMessage("#user-status", `${users.length} users loaded.`, "success");
  } catch (error) {
    setStatusMessage("#user-status", `Unable to load users: ${error.message}`, "error");
  }
}

function beginUserEdit(user) {
  editingUserId = user._id;
  document.querySelector("#user-name").value = user.name;
  document.querySelector("#user-email").value = user.email;
  document.querySelector("#user-role").value = user.role;
  document.querySelector("#user-password").value = "";
  document.querySelector("#user-password-field").classList.add("hidden");
  document.querySelector("#user-form-heading").textContent = "Edit person";
  document.querySelector("#user-submit-label").textContent = "Save changes";
  document.querySelector("#cancel-user-edit").classList.remove("hidden");
  document.querySelector("#user-form-feedback").textContent = "";
  document.querySelector("#user-form").scrollIntoView({ behavior: "smooth", block: "center" });
}

function resetUserForm() {
  editingUserId = null;
  document.querySelector("#user-form").reset();
  document.querySelector("#user-password-field").classList.remove("hidden");
  document.querySelector("#user-form-heading").textContent = "Add a person";
  document.querySelector("#user-submit-label").textContent = "Add person";
  document.querySelector("#cancel-user-edit").classList.add("hidden");
  document.querySelectorAll("#user-form .field-error").forEach((element) => { element.textContent = ""; });
}

async function removeUser(user) {
  if (!window.confirm(`Delete ${user.name}? Their task assignments will be cleared.`)) return;
  try {
    await apiRequest(`/users/${encodeURIComponent(user._id)}`, { method: "DELETE" });
    users = users.filter((item) => item._id !== user._id);
    tasks = tasks.map((task) => {
      const assigneeId = typeof task.assignedTo === "object" && task.assignedTo
        ? task.assignedTo._id
        : task.assignedTo;
      return assigneeId === user._id ? { ...task, assignedTo: null } : task;
    });
    renderUsers();
    renderAssigneeOptions();
    renderTasks();
    setStatusMessage("#user-status", "Person deleted and task assignments cleared.", "success");
  } catch (error) {
    setStatusMessage("#user-status", `Unable to delete person: ${error.message}`, "error");
  }
}

function renderExternalAnalytics(items) {
  const complete = items.filter((item) => item.completed).length;
  const pending = items.length - complete;
  const content = document.querySelector("#analytics-results");
  content.replaceChildren();

  const summary = document.createElement("div");
  summary.className = "grid gap-4 sm:grid-cols-3";
  summary.innerHTML = `
    <div class="rounded-lg bg-slate-50 p-4"><p class="text-sm text-slate-500">Sample items</p><p class="mt-1 text-2xl font-semibold">${items.length}</p></div>
    <div class="rounded-lg bg-emerald-50 p-4"><p class="text-sm text-emerald-700">Completed</p><p class="mt-1 text-2xl font-semibold text-emerald-800">${complete}</p></div>
    <div class="rounded-lg bg-amber-50 p-4"><p class="text-sm text-amber-700">Open</p><p class="mt-1 text-2xl font-semibold text-amber-800">${pending}</p></div>`;

  const heading = document.createElement("h3");
  heading.className = "mt-6 font-semibold";
  heading.textContent = "Sample tasks from the public API";
  const list = document.createElement("ul");
  list.className = "mt-3 divide-y divide-slate-100";
  for (const item of items.slice(0, 5)) {
    const row = document.createElement("li");
    row.className = "flex items-center justify-between gap-4 py-3 text-sm";
    const title = document.createElement("span");
    title.className = "min-w-0 break-words text-slate-700";
    title.textContent = item.title;
    const status = document.createElement("span");
    status.className = item.completed ? "shrink-0 text-emerald-700" : "shrink-0 text-slate-500";
    status.textContent = item.completed ? "Completed" : "Open";
    row.append(title, status);
    list.append(row);
  }
  content.append(summary, heading, list);
}

async function loadAnalytics() {
  const status = document.querySelector("#analytics-status");
  const refresh = document.querySelector("#analytics-refresh");
  const results = document.querySelector("#analytics-results");
  if (!status || !refresh || !results) return;

  status.textContent = "Loading sample analytics…";
  status.className = "mt-3 text-sm text-slate-500";
  refresh.disabled = true;
  refresh.setAttribute("aria-busy", "true");
  results.setAttribute("aria-busy", "true");
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(analyticsEndpoint, {
      method: "GET",
      mode: "cors",
      credentials: "omit",
      redirect: "error",
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`The API returned HTTP ${response.status}.`);
    if (!response.headers.get("content-type")?.includes("application/json")) {
      throw new Error("The API returned an unexpected content type.");
    }

    const body = await response.text();
    if (body.length > 32_768) throw new Error("The API response exceeded the size limit.");
    let payload;
    try {
      payload = JSON.parse(body);
    } catch {
      throw new Error("The API response was not valid JSON.");
    }

    const result = externalTodosSchema.safeParse(payload);
    if (!result.success) throw new Error("The API response did not match the expected data format.");
    renderExternalAnalytics(result.data);
    status.textContent = "Sample analytics loaded from JSONPlaceholder.";
    status.className = "mt-3 text-sm text-emerald-700";
    analyticsLoaded = true;
  } catch (error) {
    const message = error instanceof Error && error.name === "AbortError"
      ? "The analytics request timed out. Try again."
      : error instanceof Error
        ? error.message
        : "An unexpected error occurred.";
    status.textContent = `Unable to load analytics: ${message}`;
    status.className = "mt-3 text-sm text-rose-700";
  } finally {
    window.clearTimeout(timeout);
    refresh.disabled = false;
    refresh.removeAttribute("aria-busy");
    results.removeAttribute("aria-busy");
  }
}

function showPage() {
  const requestedPage = window.location.hash.slice(1) || "overview";
  const page = ["overview", "tasks", "activity", "analytics", "settings"].includes(requestedPage)
    ? requestedPage
    : "overview";
  if (requestedPage !== page) {
    window.history.replaceState(null, "", "#overview");
  }
  const pageTitles = {
    overview: "Overview",
    tasks: "Tasks",
    activity: "Activity & chat",
    analytics: "Analytics",
    settings: "Settings",
  };
  document.title = `${pageTitles[page]} — PulseWorks AI`;

  document.querySelectorAll("[data-page]").forEach((section) => {
    section.classList.toggle("hidden", section.dataset.page !== page);
  });
  document.querySelectorAll("[data-nav]").forEach((link) => {
    const active = link.dataset.nav === page;
    link.className = active
      ? "flex items-center gap-3 rounded-lg bg-indigo-50 px-3 py-2.5 text-sm font-medium text-indigo-700"
      : "flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50";
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });

  if (page === "analytics" && !analyticsLoaded) loadAnalytics();
}

function showAuthView(message = "") {
  document.querySelector("#workspace-view").classList.add("hidden");
  const authView = document.querySelector("#auth-view");
  authView.classList.remove("hidden");
  authView.classList.add("flex");
  setStatusMessage("#auth-feedback", message, message ? "error" : "neutral");
}

async function showWorkspace(user) {
  document.querySelector("#auth-view").classList.add("hidden");
  document.querySelector("#auth-view").classList.remove("flex");
  document.querySelector("#workspace-view").classList.remove("hidden");
  document.querySelector("#current-user-label").textContent = `${user.name} · ${user.role}`;
  document.querySelector("#user-avatar").textContent = user.name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join("");
  document.querySelector("#welcome-heading").textContent = `Welcome, ${user.name}`;
  document.querySelector("#admin-user-directory").classList.toggle("hidden", user.role !== "Admin");
  currentUser = user;
  tasks = [];
  users = [];
  activityItems = [];
  chatMessages = [];
  notificationItems = [];
  unreadNotifications = 0;
  renderNotifications();
  connectRealtime();
  if (user.role === "Admin") await Promise.all([loadTasks(), loadUsers(), loadWorkspaceActivity()]);
  else await Promise.all([loadTasks(), loadWorkspaceActivity()]);
  if (user.role !== "Admin") {
    renderUsers();
    renderAssigneeOptions();
  }
}

async function restoreSession() {
  try {
    const result = authUserSchema.safeParse((await apiRequest("/auth/me")).user);
    if (!result.success) throw new Error("The API returned an account in an unexpected format.");
    await showWorkspace(result.data);
  } catch (error) {
    showAuthView(error.status === 401 ? "" : `Unable to connect to the workspace: ${error.message}`);
  }
}

app.innerHTML = `
  <section id="auth-view" class="hidden min-h-screen items-center justify-center bg-slate-50 p-5">
    <div class="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 shadow-sm">
      <div class="mb-6 flex items-center gap-3">
        <span class="grid h-11 w-11 place-items-center rounded-xl bg-indigo-600 text-white">${icon("sparkle", "h-5 w-5")}</span>
        <div><h1 class="text-xl font-semibold">PulseWorks AI</h1><p class="text-sm text-slate-500">Secure enterprise workspace</p></div>
      </div>
      <h2 id="auth-heading" class="text-lg font-semibold">Sign in</h2>
      <p id="auth-description" class="mt-1 text-sm text-slate-500">Use your account to access your workspace.</p>
      <form id="auth-form" class="mt-5 space-y-4" novalidate>
        <div id="auth-name-field" class="hidden">
          <label class="mb-1.5 block text-sm font-medium" for="auth-name">Name</label>
          <input class="form-control" id="auth-name" name="name" maxlength="80" autocomplete="name" />
        </div>
        <div>
          <label class="mb-1.5 block text-sm font-medium" for="auth-email">Email</label>
          <input class="form-control" id="auth-email" name="email" type="email" maxlength="254" autocomplete="email" required />
        </div>
        <div>
          <label class="mb-1.5 block text-sm font-medium" for="auth-password">Password</label>
          <input class="form-control" id="auth-password" name="password" type="password" minlength="10" maxlength="72" autocomplete="current-password" required />
          <p id="auth-password-hint" class="mt-1 text-xs text-slate-500"></p>
        </div>
        <p id="auth-feedback" class="min-h-5 text-sm" role="status" aria-live="polite"></p>
        <button id="auth-submit" class="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-wait disabled:opacity-60" type="submit">Sign in</button>
      </form>
      <p class="mt-5 text-center text-sm text-slate-500">
        <span id="auth-switch-prompt">New to PulseWorks?</span>
        <button id="auth-switch" class="font-medium text-indigo-700 hover:text-indigo-800" type="button">Create an account</button>
      </p>
    </div>
  </section>
  <div id="workspace-view" class="hidden">
  <div class="min-h-screen">
    ${renderBanner()}
    <header class="flex h-16 items-center justify-between border-b border-slate-200 bg-white px-5 md:px-8">
      <a class="flex items-center gap-2.5 font-semibold tracking-tight" href="#" aria-label="PulseWorks AI home">
        <span class="grid h-9 w-9 place-items-center rounded-xl bg-indigo-600 text-white">${icon("sparkle", "h-5 w-5")}</span>
        <span>PulseWorks <span class="text-indigo-600">AI</span></span>
      </a>
      <div class="flex items-center gap-3">
        <span id="current-user-label" class="hidden text-sm text-slate-500 sm:block"></span>
        <button id="logout-button" class="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700 hover:bg-slate-50" type="button">Sign out</button>
        <div class="relative">
          <button id="notification-button" class="relative grid h-9 w-9 place-items-center rounded-full text-slate-500 hover:bg-slate-100" type="button" aria-label="Notifications" aria-expanded="false" aria-controls="notification-popover">${icon("bell")}
            <span id="notification-count" class="hidden absolute -right-1 -top-1 min-w-4 rounded-full bg-rose-600 px-1 text-[10px] font-semibold leading-4 text-white"></span>
          </button>
          <div id="notification-popover" class="hidden absolute right-0 top-11 z-20 w-80 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg">
            <div class="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <p class="text-sm font-semibold">Notifications</p>
              <button id="notification-clear" class="text-xs font-medium text-indigo-700 hover:text-indigo-900" type="button">Mark all read</button>
            </div>
            <div id="notification-list" class="max-h-80 overflow-y-auto"></div>
          </div>
        </div>
        <div id="user-avatar" class="grid h-9 w-9 place-items-center rounded-full bg-indigo-100 text-sm font-semibold text-indigo-700" aria-label="User avatar">PW</div>
      </div>
    </header>

    <div class="mx-auto flex max-w-[1440px] flex-col md:min-h-[calc(100vh-4rem)] md:flex-row">
      <aside class="border-b border-slate-200 bg-white p-4 md:w-60 md:shrink-0 md:border-b-0 md:border-r md:p-5">
        <p class="mb-3 px-3 text-xs font-semibold uppercase tracking-wide text-slate-400">Workspace</p>
        <nav class="flex gap-2 md:flex-col" aria-label="Main navigation">
          <a class="flex items-center gap-3 rounded-lg bg-indigo-50 px-3 py-2.5 text-sm font-medium text-indigo-700" href="#overview" data-nav="overview" aria-current="page">
            ${icon("grid", "h-4 w-4")} Overview
          </a>
          <a class="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50" href="#tasks" data-nav="tasks">
            ${icon("check", "h-4 w-4")} Tasks
          </a>
          <a class="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50" href="#activity" data-nav="activity">
            ${icon("bell", "h-4 w-4")} Activity &amp; chat
          </a>
          <a class="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50" href="#analytics" data-nav="analytics">
            ${icon("chart", "h-4 w-4")} Analytics
          </a>
          <a class="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50" href="#settings" data-nav="settings">
            ${icon("settings", "h-4 w-4")} Settings
          </a>
        </nav>
      </aside>

      <main class="min-w-0 flex-1 p-5 md:p-8">
        <section data-page="overview">
        <div class="mb-6">
          <p id="today-date" class="text-sm text-slate-500"></p>
          <h1 id="welcome-heading" class="mt-1 text-2xl font-semibold tracking-tight">Welcome</h1>
          <p class="mt-1 text-sm text-slate-500">Here’s what’s happening in your workspace.</p>
        </div>
        <div id="overview-summary" class="grid gap-4 sm:grid-cols-3"></div>
        <div class="mt-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 class="font-semibold">Your workspace at a glance</h2>
          <p class="mt-1 text-sm text-slate-500">Manage tasks, explore sample analytics, or update your preferences from the navigation.</p>
          <a class="mt-4 inline-flex rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700" href="#tasks">Go to tasks</a>
        </div>
        </section>

        <section class="hidden" data-page="activity">
          <div class="mb-6">
            <h1 class="text-2xl font-semibold tracking-tight">Activity &amp; chat</h1>
            <p class="mt-1 text-sm text-slate-500">See workspace updates and talk with your team in real time.</p>
            <p id="realtime-status" class="mt-2 text-sm text-slate-500" role="status" aria-live="polite">Connecting to live updates…</p>
          </div>
          <div class="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(320px,420px)]">
            <section class="rounded-xl border border-slate-200 bg-white p-5 shadow-sm" aria-labelledby="activity-heading">
              <div class="mb-2 flex items-center justify-between">
                <div>
                  <h2 id="activity-heading" class="font-semibold">Workspace activity</h2>
                  <p class="mt-1 text-sm text-slate-500">Recent changes from your team.</p>
                </div>
                <span class="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700">Live</span>
              </div>
              <div id="activity-list" class="max-h-[620px] overflow-y-auto"></div>
            </section>
            <section class="flex h-[620px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm" aria-labelledby="chat-heading">
              <div class="border-b border-slate-100 p-5">
                <h2 id="chat-heading" class="font-semibold">Team chat</h2>
                <p class="mt-1 text-sm text-slate-500">A shared conversation for your workspace.</p>
              </div>
              <div id="chat-messages" class="flex-1 space-y-3 overflow-y-auto p-4" aria-live="polite"></div>
              <form id="chat-form" class="border-t border-slate-100 p-3">
                <label class="sr-only" for="chat-input">Write a message</label>
                <div class="flex items-end gap-2">
                  <textarea id="chat-input" class="form-control max-h-28 min-h-11 resize-y" maxlength="1000" rows="1" placeholder="Write a message…" required></textarea>
                  <button id="chat-send" class="shrink-0 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50" type="submit">Send</button>
                </div>
                <p id="chat-status" class="mt-2 min-h-4 text-xs text-rose-600" role="status" aria-live="polite"></p>
              </form>
            </section>
          </div>
        </section>

        <section class="hidden" data-page="tasks">
        <div class="mb-6">
          <h1 class="text-2xl font-semibold tracking-tight">Tasks</h1>
          <p class="mt-1 text-sm text-slate-500">Create and track your workspace tasks.</p>
        </div>
        <div class="grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
          <section aria-labelledby="tasks-heading">
            <div class="mb-4 flex items-center justify-between">
              <div>
                <h2 id="tasks-heading" class="text-lg font-semibold">Your tasks</h2>
                <p id="task-count" class="mt-0.5 text-sm text-slate-500"></p>
              </div>
              <button id="refresh-tasks" class="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600 hover:bg-slate-50" type="button">Refresh</button>
            </div>
            <p id="task-status" class="mb-3 min-h-5 text-sm text-slate-500" role="status" aria-live="polite">Connecting to the API…</p>
            <div id="task-list" class="space-y-3"></div>
          </section>

          <section class="h-fit rounded-xl border border-slate-200 bg-white p-5 shadow-sm" aria-labelledby="create-heading">
            <div class="mb-5">
              <div class="mb-3 grid h-9 w-9 place-items-center rounded-lg bg-indigo-50 text-indigo-600">${icon("plus", "h-5 w-5")}</div>
              <h2 id="task-form-heading" class="text-lg font-semibold">Create a task</h2>
              <p id="task-form-description" class="mt-1 text-sm text-slate-500">Add a task to your workspace.</p>
            </div>
            <form id="task-form" novalidate>
              <label class="mb-1.5 block text-sm font-medium" for="title">Task title</label>
              <input class="form-control mb-1" id="title" name="title" placeholder="What needs to be done?" maxlength="80" required />
              <p class="field-error mb-4 min-h-4 text-xs text-rose-600" data-error="title"></p>

              <label class="mb-1.5 block text-sm font-medium" for="description">Description <span class="font-normal text-slate-400">(optional)</span></label>
              <textarea class="form-control mb-1 resize-y" id="description" name="description" placeholder="Add a few details..." rows="3" maxlength="240"></textarea>
              <p class="field-error mb-4 min-h-4 text-xs text-rose-600" data-error="description"></p>

              <div class="grid grid-cols-2 gap-3">
                <div>
                  <label class="mb-1.5 block text-sm font-medium" for="priority">Priority</label>
                  <select class="form-control" id="priority" name="priority">
                    <option>Low</option>
                    <option selected>Medium</option>
                    <option>High</option>
                  </select>
                </div>
                <div>
                  <label class="mb-1.5 block text-sm font-medium" for="dueDate">Due date</label>
                  <input class="form-control" id="dueDate" name="dueDate" type="date" />
                </div>
              </div>
              <p class="field-error mt-1 min-h-4 text-xs text-rose-600" data-error="dueDate"></p>

              <label class="mb-1.5 mt-3 block text-sm font-medium" for="assignedTo">Assign to <span class="font-normal text-slate-400">(optional)</span></label>
              <select class="form-control" id="assignedTo" name="assignedTo">
                <option value="">Unassigned</option>
              </select>

              <label class="mb-1.5 mt-3 block text-sm font-medium" for="attachments">Image attachments <span class="font-normal text-slate-400">(up to 5 MB each)</span></label>
              <input class="form-control" id="attachments" name="attachments" type="file" accept="image/*" multiple />
              <p class="field-error mt-1 min-h-4 text-xs text-rose-600" data-error="attachments"></p>

              <div class="mt-4 flex gap-2">
                <button class="flex flex-1 items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2" type="submit">
                  ${icon("plus", "h-4 w-4")} <span id="task-submit-label">Add task</span>
                </button>
                <button id="cancel-task-edit" class="hidden rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50" type="button">Cancel</button>
              </div>
              <p id="form-success" class="mt-3 min-h-4 text-center text-xs text-emerald-700" role="status"></p>
            </form>
          </section>
        </div>
        </section>

        <section class="hidden" data-page="analytics">
          <div class="mb-6">
            <h1 class="text-2xl font-semibold tracking-tight">Analytics</h1>
            <p class="mt-1 text-sm text-slate-500">A small sample report from a public API, separate from your workspace tasks.</p>
          </div>
          <div class="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <h2 class="font-semibold">External sample data</h2>
              <button id="analytics-refresh" class="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-wait disabled:opacity-60" type="button">Refresh</button>
            </div>
            <p id="analytics-status" class="mt-3 text-sm text-slate-500" role="status" aria-live="polite">Analytics will load when you open this page.</p>
            <div id="analytics-results" class="mt-5"></div>
          </div>
        </section>

        <section class="hidden" data-page="settings">
          <div class="mb-6">
            <h1 class="text-2xl font-semibold tracking-tight">Settings</h1>
            <p class="mt-1 text-sm text-slate-500">Workspace preferences.</p>
          </div>
          <div class="max-w-2xl rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 class="font-semibold">Preferences</h2>
            <p class="mt-1 text-sm text-slate-500">These settings are local to this browser.</p>
            <label class="mt-5 flex items-center justify-between gap-4 border-t border-slate-100 pt-4 text-sm">
              <span><span class="block font-medium text-slate-800">Workspace notifications</span><span class="text-slate-500">Show task and workspace updates.</span></span>
              <input id="notifications-setting" class="h-4 w-4 accent-indigo-600" type="checkbox" checked />
            </label>
            <p id="settings-status" class="mt-3 text-sm text-slate-500" role="status"></p>
          </div>
          <section id="admin-user-directory" class="mt-6 max-w-2xl rounded-xl border border-slate-200 bg-white p-5 shadow-sm" aria-labelledby="users-heading">
            <div class="mb-4">
              <h2 id="users-heading" class="font-semibold">Team directory</h2>
              <p class="mt-1 text-sm text-slate-500">Manage people and assign them to tasks.</p>
            </div>
            <p id="user-status" class="mb-4 min-h-5 text-sm text-slate-500" role="status" aria-live="polite">Connecting to the API…</p>
            <div id="user-list" class="space-y-2"></div>
            <p id="user-count" class="mt-3 text-xs text-slate-500"></p>
            <form id="user-form" class="mt-5 border-t border-slate-100 pt-4" novalidate>
              <h3 id="user-form-heading" class="mb-3 font-medium">Add a person</h3>
              <label class="mb-1.5 block text-sm font-medium" for="user-name">Name</label>
              <input class="form-control mb-1" id="user-name" name="name" maxlength="80" required />
              <p class="field-error mb-3 min-h-4 text-xs text-rose-600" data-user-error="name"></p>
              <label class="mb-1.5 block text-sm font-medium" for="user-email">Email</label>
              <input class="form-control mb-1" id="user-email" name="email" type="email" maxlength="254" required />
              <p class="field-error mb-3 min-h-4 text-xs text-rose-600" data-user-error="email"></p>
              <label class="mb-1.5 block text-sm font-medium" for="user-role">Role</label>
              <select class="form-control mb-3" id="user-role" name="role">
                <option value="Member">Member</option>
                <option value="Admin">Admin</option>
              </select>
              <div id="user-password-field">
                <label class="mb-1.5 block text-sm font-medium" for="user-password">Temporary password</label>
                <input class="form-control mb-1" id="user-password" name="password" type="password" minlength="10" maxlength="72" autocomplete="new-password" />
                <p class="field-error mb-3 min-h-4 text-xs text-rose-600" data-user-error="password"></p>
              </div>
              <div class="flex gap-2">
                <button class="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700" type="submit"><span id="user-submit-label">Add person</span></button>
                <button id="cancel-user-edit" class="hidden rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700 hover:bg-slate-50" type="button">Cancel</button>
              </div>
              <p id="user-form-feedback" class="mt-3 min-h-4 text-sm" role="status"></p>
            </form>
          </section>
        </section>
      </main>
    </div>
  </div>
  </div>`;

renderTasks();
renderUsers();
renderOverview();
renderAssigneeOptions();
renderActivity();
renderChat();
renderNotifications();
document.querySelector("#today-date").textContent = new Intl.DateTimeFormat("en", {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
}).format(new Date());
showPage();

window.addEventListener("hashchange", showPage);

document.querySelector(".banner-dismiss")?.addEventListener("click", () => {
  document.querySelector(".system-banner")?.remove();
});

const notificationsSetting = document.querySelector("#notifications-setting");
const settingsStatus = document.querySelector("#settings-status");
try {
  notificationsSetting.checked = localStorage.getItem("pulseworks-notifications") !== "off";
} catch {
  settingsStatus.textContent = "Browser storage is unavailable; this preference will not persist.";
}
notificationsSetting.addEventListener("change", () => {
  try {
    localStorage.setItem("pulseworks-notifications", notificationsSetting.checked ? "on" : "off");
    settingsStatus.textContent = "Preference saved on this device.";
  } catch {
    settingsStatus.textContent = "Unable to save this preference in browser storage.";
  }
});
document.querySelector("#analytics-refresh").addEventListener("click", loadAnalytics);
document.querySelector("#refresh-tasks").addEventListener("click", loadTasks);
const notificationButton = document.querySelector("#notification-button");
const notificationPopover = document.querySelector("#notification-popover");
notificationButton.addEventListener("click", () => {
  const isOpen = !notificationPopover.classList.contains("hidden");
  notificationPopover.classList.toggle("hidden", isOpen);
  notificationButton.setAttribute("aria-expanded", String(!isOpen));
});
document.querySelector("#notification-clear").addEventListener("click", () => {
  unreadNotifications = 0;
  renderNotifications();
});
document.addEventListener("click", (event) => {
  if (!notificationPopover.contains(event.target) && !notificationButton.contains(event.target)) {
    notificationPopover.classList.add("hidden");
    notificationButton.setAttribute("aria-expanded", "false");
  }
});
document.querySelector("#chat-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = document.querySelector("#chat-input");
  const button = document.querySelector("#chat-send");
  const text = input.value.trim();
  const status = document.querySelector("#chat-status");
  status.textContent = "";
  if (!text) {
    status.textContent = "Write a message before sending.";
    return;
  }
  if (!realtimeSocket?.connected) {
    status.textContent = "Chat is offline. Reconnect before sending.";
    return;
  }
  button.disabled = true;
  realtimeSocket.timeout(8000).emit("chat:send", { text }, (timeoutError, result) => {
    if (timeoutError) {
      status.textContent = "The message could not be delivered. Please try again.";
      button.disabled = false;
      return;
    }
    if (result?.error) {
      status.textContent = result.error;
    } else {
      input.value = "";
      status.textContent = "";
    }
    button.disabled = false;
  });
});
let registering = false;
const authForm = document.querySelector("#auth-form");
const authNameField = document.querySelector("#auth-name-field");
const authPassword = document.querySelector("#auth-password");

document.querySelector("#auth-switch").addEventListener("click", () => {
  registering = !registering;
  document.querySelector("#auth-heading").textContent = registering ? "Create your account" : "Sign in";
  document.querySelector("#auth-description").textContent = registering
    ? "Register as a Member to get started."
    : "Use your account to access your workspace.";
  document.querySelector("#auth-submit").textContent = registering ? "Create account" : "Sign in";
  document.querySelector("#auth-switch-prompt").textContent = registering ? "Already have an account?" : "New to PulseWorks?";
  document.querySelector("#auth-switch").textContent = registering ? "Sign in" : "Create an account";
  authNameField.classList.toggle("hidden", !registering);
  authPassword.autocomplete = registering ? "new-password" : "current-password";
  document.querySelector("#auth-password-hint").textContent = registering
    ? "Use at least 10 characters (maximum 72 bytes)."
    : "";
  authForm.reset();
  setStatusMessage("#auth-feedback", "");
});

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submitButton = document.querySelector("#auth-submit");
  const feedback = document.querySelector("#auth-feedback");
  feedback.textContent = "";
  submitButton.disabled = true;
  const formData = new FormData(authForm);
  const body = Object.fromEntries(formData.entries());
  try {
    const result = await apiRequest(`/auth/${registering ? "register" : "login"}`, {
      method: "POST",
      body,
    });
    const user = authUserSchema.safeParse(result?.user);
    if (!user.success) throw new Error("The API returned an account in an unexpected format.");
    await showWorkspace(user.data);
  } catch (error) {
    setStatusMessage("#auth-feedback", error.message, "error");
  } finally {
    submitButton.disabled = false;
  }
});

document.querySelector("#logout-button").addEventListener("click", async () => {
  const button = document.querySelector("#logout-button");
  button.disabled = true;
  try {
    await apiRequest("/auth/logout", { method: "POST" });
    realtimeSocket?.disconnect();
    realtimeSocket = null;
    currentUser = null;
    tasks = [];
    users = [];
    activityItems = [];
    chatMessages = [];
    notificationItems = [];
    unreadNotifications = 0;
    renderTasks();
    renderUsers();
    renderActivity();
    renderChat();
    renderNotifications();
    showAuthView();
  } catch (error) {
    setStatusMessage("#task-status", `Unable to sign out: ${error.message}`, "error");
  } finally {
    button.disabled = false;
  }
});

void restoreSession();

const form = document.querySelector("#task-form");
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  document.querySelectorAll("#task-form .field-error").forEach((element) => { element.textContent = ""; });
  document.querySelector("#form-success").textContent = "";

  const selectedFiles = Array.from(document.querySelector("#attachments").files);
  const invalidFile = selectedFiles.find((file) => !file.type.startsWith("image/") || file.size > 5 * 1024 * 1024);
  if (invalidFile) {
    const errorElement = document.querySelector('[data-error="attachments"]');
    errorElement.textContent = invalidFile.size > 5 * 1024 * 1024
      ? "Each image must be 5 MB or smaller."
      : "Choose image files only.";
    return;
  }

  const data = Object.fromEntries(
    [...new FormData(form).entries()].filter(([name]) => name !== "attachments"),
  );
  const result = taskSchema.safeParse(data);
  if (!result.success) {
    for (const issue of result.error.issues) {
      const field = issue.path[0];
      const errorElement = document.querySelector(`[data-error="${field}"]`);
      if (errorElement && !errorElement.textContent) errorElement.textContent = issue.message;
    }
    return;
  }

  const submitButton = form.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  const payload = {
    ...result.data,
    dueDate: result.data.dueDate || null,
    assignedTo: result.data.assignedTo || null,
  };
  const wasEditing = Boolean(editingTaskId);
  let savedTask;
  try {
    if (editingTaskId) {
      savedTask = await updateTask(editingTaskId, payload);
    } else {
      const result = taskResponseSchema.safeParse(await apiRequest("/tasks", {
        method: "POST",
        body: payload,
      }));
      if (!result.success) throw new Error("The API returned a created task in an unexpected format.");
      savedTask = result.data;
      tasks.unshift(savedTask);
      tasksLoaded = true;
      renderTasks();
      renderOverview();
    }
  } catch (error) {
    setStatusMessage("#form-success", `Unable to save task: ${error.message}`, "error");
    submitButton.disabled = false;
    return;
  }

  resetTaskForm();
  try {
    await uploadTaskAttachments(savedTask._id, selectedFiles);
    const action = wasEditing ? "updated" : "added";
    setStatusMessage("#form-success", `Task ${action}.`, "success");
    setStatusMessage("#task-status", `Task ${action}.`, "success");
  } catch (error) {
    setStatusMessage("#form-success", `Task saved, but an attachment could not be uploaded: ${error.message}`, "error");
    setStatusMessage("#task-status", "Task saved, but an attachment upload failed.", "error");
  } finally {
    submitButton.disabled = false;
  }
});
document.querySelector("#cancel-task-edit").addEventListener("click", resetTaskForm);

const userForm = document.querySelector("#user-form");
userForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  document.querySelectorAll("#user-form .field-error").forEach((element) => { element.textContent = ""; });
  document.querySelector("#user-form-feedback").textContent = "";

  const result = userSchema.safeParse(Object.fromEntries(new FormData(userForm).entries()));
  if (!result.success) {
    for (const issue of result.error.issues) {
      const errorElement = document.querySelector(`[data-user-error="${issue.path[0]}"]`);
      if (errorElement && !errorElement.textContent) errorElement.textContent = issue.message;
    }
    return;
  }

  const wasEditing = Boolean(editingUserId);
  if (!wasEditing && (typeof result.data.password !== "string"
      || result.data.password.length < 10
      || new TextEncoder().encode(result.data.password).length > 72)) {
    document.querySelector('[data-user-error="password"]').textContent =
      "Password must be at least 10 characters and no more than 72 bytes.";
    return;
  }

  const submitButton = userForm.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  try {
    const user = userResponseSchema.safeParse(await apiRequest(
      wasEditing ? `/users/${encodeURIComponent(editingUserId)}` : "/users",
      {
        method: wasEditing ? "PATCH" : "POST",
        body: wasEditing
          ? { name: result.data.name, email: result.data.email, role: result.data.role }
          : result.data,
      },
    ));
    if (!user.success) throw new Error("The API returned a user in an unexpected format.");
    if (editingUserId) {
      users = users.map((item) => item._id === user.data._id ? user.data : item);
      tasks = tasks.map((task) => {
        if (typeof task.assignedTo === "object" && task.assignedTo?._id === user.data._id) {
          return { ...task, assignedTo: user.data };
        }
        return task;
      });
    } else {
      users.unshift(user.data);
    }
    renderUsers();
    renderAssigneeOptions();
    renderTasks();
    resetUserForm();
    setStatusMessage("#user-form-feedback", wasEditing ? "Person updated." : "Person added.", "success");
    setStatusMessage("#user-status", wasEditing ? "Person updated." : "Person added.", "success");
  } catch (error) {
    setStatusMessage("#user-form-feedback", `Unable to save person: ${error.message}`, "error");
  } finally {
    submitButton.disabled = false;
  }
});
document.querySelector("#cancel-user-edit").addEventListener("click", resetUserForm);
