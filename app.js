/* AI 비서실 · app.js
 *  - 구글 로그인(GSI) 게이트, 세션 토큰은 sessionStorage 에만
 *  - 비서실 지시: 대상 선택 → 1회 질문 → 25초 폴링 → 화면에 뜨면 즉시 ack
 *  - 에이전트 채팅방: 28초 피드 동기화, 말풍선, 정리·되돌리기(화면에서만)
 *  - 3인 구분: 나(오른쪽 노랑) · 피클AI(왼쪽 민트) · 메타 뮤즈(왼쪽 연보라)
 */
(() => {
  "use strict";

  // ── 설정 ────────────────────────────────────────────────
  const CFG = window.AI_OFFICE_CONFIG || {};
  const RELAY_URL = String(CFG.RELAY_URL || "").replace(/\/+$/, "");
  const GOOGLE_CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || "");
  const IS_CONFIGURED =
    /^https?:\/\//.test(RELAY_URL) &&
    !RELAY_URL.includes("your-relay") &&
    GOOGLE_CLIENT_ID.endsWith(".apps.googleusercontent.com") &&
    !GOOGLE_CLIENT_ID.startsWith("YOUR_GOOGLE_CLIENT_ID");

  const DIRECT_POLL_MS = 25_000;
  const ROOM_POLL_MS = 28_000;
  const TURN_CHOICES = [4, 6, 8];

  const KEY = {
    token: "aiOffice.token",
    email: "aiOffice.email",
    tab: "aiOffice.tab",
    mode: "aiOffice.mode",
    turns: "aiOffice.turns",
    directTarget: "aiOffice.directTarget",
    roomTarget: "aiOffice.roomTarget",
    directItems: "aiOffice.directItems",
    acked: "aiOffice.acked",
    tidy: "aiOffice.tidy",
  };

  const LABEL = { muse: "메타 뮤즈", pickle: "피클AI" };
  const AVATAR = { muse: "뮤", pickle: "피", me: "나" };
  const SPEAKER_OF_SOURCE = { web: "muse", "agent-room": "muse", pickle: "pickle" };

  const MEETING_HEADER = /^\[자동 회의 (\d+)\/(\d+)\]\s*주제:\s*([\s\S]*)$/;

  // ── 작은 도우미 ────────────────────────────────────────
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  function readSession(key) {
    try {
      return sessionStorage.getItem(key) || "";
    } catch (error) {
      return "";
    }
  }

  function writeSession(key, value) {
    try {
      if (value === null || value === undefined || value === "") sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, String(value));
    } catch (error) {
      /* 시크릿 모드 등 저장 불가 → 메모리 상태만 사용 */
    }
  }

  function readJSON(key, fallback) {
    const raw = readSession(key);
    if (!raw) return fallback;
    try {
      const parsed = JSON.parse(raw);
      return parsed ?? fallback;
    } catch (error) {
      return fallback;
    }
  }

  function writeJSON(key, value) {
    writeSession(key, JSON.stringify(value));
  }

  function clock(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  }

  function parseMeeting(text) {
    const match = MEETING_HEADER.exec(String(text || ""));
    if (!match) return null;
    return {
      turn: Number(match[1]),
      max: Number(match[2]),
      topic: String(match[3] || "").split("\n")[0].trim(),
    };
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  // ── 상태 ────────────────────────────────────────────────
  const state = {
    token: readSession(KEY.token),
    email: readSession(KEY.email),
    tab: readSession(KEY.tab) === "room" ? "room" : "direct",
    mode: readSession(KEY.mode) === "single" ? "single" : "meeting",
    turns: TURN_CHOICES.includes(Number(readSession(KEY.turns))) ? Number(readSession(KEY.turns)) : 4,
    directTarget: readSession(KEY.directTarget) === "pickle" ? "pickle" : "muse",
    roomTarget: readSession(KEY.roomTarget) === "pickle" ? "pickle" : "muse",
    directItems: Array.isArray(readJSON(KEY.directItems, [])) ? readJSON(KEY.directItems, []) : [],
    acked: new Set(readJSON(KEY.acked, [])),
    tidyStack: Array.isArray(readJSON(KEY.tidy, [])) ? readJSON(KEY.tidy, []) : [],
    feed: [],
    feedAt: null,
    timers: { direct: null, room: null },
    busy: { direct: false, room: false },
  };

  // ── API ────────────────────────────────────────────────
  class ApiError extends Error {
    constructor(message, status) {
      super(message);
      this.name = "ApiError";
      this.status = status;
    }
  }

  async function api(path, options = {}) {
    const { method = "GET", body = null, params = null, auth = true } = options;
    if (!RELAY_URL) throw new ApiError("RELAY_URL 이 설정되지 않았어요.", 0);
    const url = new URL(RELAY_URL + path);
    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, value);
      });
    }
    const headers = { Accept: "application/json" };
    if (auth && state.token) headers.Authorization = `Bearer ${state.token}`;
    if (body !== null) headers["Content-Type"] = "application/json";

    let response;
    try {
      response = await fetch(url.toString(), {
        method,
        headers,
        body: body === null ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      throw new ApiError("릴레이에 연결하지 못했어요. 네트워크나 서버 상태를 확인해 주세요.", 0);
    }

    if (response.status === 401) {
      const detail = await response
        .clone()
        .json()
        .then((data) => data.detail)
        .catch(() => "");
      if (auth) handleSessionExpired(detail);
      throw new ApiError(detail || "세션이 만료됐어요. 다시 로그인해 주세요.", 401);
    }

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new ApiError(data.detail || `요청에 실패했어요 (${response.status})`, response.status);
    }
    return data;
  }

  // ── 화면 전환 ───────────────────────────────────────────
  function showLogin(message) {
    stopPolling();
    $("#main-screen").hidden = true;
    $("#login-screen").hidden = false;
    const errorBox = $("#login-error");
    if (message) {
      errorBox.textContent = message;
      errorBox.hidden = false;
    } else {
      errorBox.hidden = true;
      errorBox.textContent = "";
    }
  }

  function showMain() {
    $("#login-screen").hidden = true;
    $("#main-screen").hidden = false;
    $("#header-user").textContent = state.email ? `${state.email}` : "피클 × 메타 뮤즈";
  }

  function handleSessionExpired(detail) {
    state.token = "";
    writeSession(KEY.token, "");
    showLogin(detail || "세션이 만료됐어요. 다시 로그인해 주세요.");
  }

  function toast(message) {
    const box = $("#toast");
    box.textContent = message;
    box.hidden = false;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => {
      box.hidden = true;
    }, 2600);
  }

  // ── 로그인(GSI) ────────────────────────────────────────
  function renderSetupNotice() {
    const notice = $("#setup-notice");
    notice.hidden = false;
    notice.textContent = "";
    notice.append(
      el("strong", null, "config.js 를 먼저 채워 주세요."),
      el("br"),
      el("span", null, "① GOOGLE_CLIENT_ID ② RELAY_URL — 이 두 값이 있어야 구글 로그인이 켜집니다. "),
      el("span", null, "서버(Render)에는 GOOGLE_CLIENT_ID · ALLOWED_EMAILS · RELAY_SHARED_KEY · SESSION_SECRET 을 넣고, "),
      el("span", null, "ALLOWED_ORIGINS 에는 이 페이지 주소를 넣어 주세요."),
    );
    $("#login-error").hidden = true;
  }

  function initGoogleSignIn(attempt = 0) {
    if (!IS_CONFIGURED) return;
    const slot = $("#gsi-button");
    if (!(window.google && window.google.accounts && window.google.accounts.id)) {
      if (attempt < 40) {
        setTimeout(() => initGoogleSignIn(attempt + 1), 250);
      } else {
        slot.classList.add("is-empty");
        showLoginError("구글 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인하고 새로고침해 주세요.");
      }
      return;
    }
    slot.classList.remove("is-empty");
    window.google.accounts.id.initialize({
      client_id: GOOGLE_CLIENT_ID,
      callback: onGoogleCredential,
      auto_select: false,
      ux_mode: "popup",
      locale: "ko",
    });
    slot.innerHTML = "";
    window.google.accounts.id.renderButton(slot, {
      type: "standard",
      theme: "outline",
      size: "large",
      text: "signin_with",
      shape: "pill",
      logo_alignment: "left",
      width: 280,
    });
  }

  function showLoginError(message) {
    const box = $("#login-error");
    box.textContent = message;
    box.hidden = false;
  }

  async function onGoogleCredential(response) {
    if (!response || !response.credential) {
      showLoginError("구글 로그인 응답을 받지 못했어요. 다시 시도해 주세요.");
      return;
    }
    $("#login-error").hidden = true;
    try {
      const data = await api("/api/auth/google", {
        method: "POST",
        body: { id_token: response.credential },
        auth: false,
      });
      state.token = data.token;
      state.email = data.email || "";
      writeSession(KEY.token, state.token);
      writeSession(KEY.email, state.email);
      enterApp();
    } catch (error) {
      showLoginError(error.message || "로그인하지 못했어요.");
    }
  }

  function logout() {
    state.token = "";
    state.email = "";
    state.feed = [];
    state.directItems = [];
    state.acked = new Set();
    state.tidyStack = [];
    [KEY.token, KEY.email, KEY.directItems, KEY.acked, KEY.tidy].forEach((key) => writeSession(key, ""));
    showLogin("");
    initGoogleSignIn();
  }

  // ── 탭 ────────────────────────────────────────────────
  function setTab(tab) {
    state.tab = tab === "room" ? "room" : "direct";
    writeSession(KEY.tab, state.tab);
    const isDirect = state.tab === "direct";
    $("#tab-direct").hidden = !isDirect;
    $("#tab-room").hidden = isDirect;
    $$(".tab").forEach((button) => {
      const active = button.dataset.tab === state.tab;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    });
    if (!isDirect) syncFeed();
    else updateDirectStatus();
  }

  // ── 비서실 지시 ────────────────────────────────────────
  function persistDirect() {
    if (state.directItems.length > 50) state.directItems = state.directItems.slice(-50);
    writeJSON(KEY.directItems, state.directItems);
  }

  function chip(label, kind) {
    return el("span", `chip${kind ? " " + kind : ""}`, label);
  }

  function renderDirect() {
    const list = $("#direct-list");
    const sorted = state.directItems.slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    list.textContent = "";
    $("#direct-empty").hidden = sorted.length > 0;

    sorted.forEach((item) => {
      const target = item.target === "pickle" ? "pickle" : "muse";
      const answered = Boolean(item.reply);
      const card = el("article", "card");

      const head = el("div", "card-head");
      head.append(chip(LABEL[target], target));
      head.append(chip(answered ? "답변 도착" : "답변 기다리는 중", answered ? "done" : "waiting"));
      head.append(el("span", "card-time", clock(item.createdAt)));
      card.append(head);

      card.append(el("p", "card-question", item.message));

      if (answered) {
        card.append(el("p", `card-answer ${target}`, item.reply));
        if (!state.acked.has(item.id)) markAcked(item.id);
      } else {
        const waiting = el("p", "card-waiting");
        const dots = el("span", "typing");
        dots.append(el("i"), el("i"), el("i"));
        waiting.append(dots, el("span", null, "다음 답변을 기다려요"));
        card.append(waiting);
      }

      list.append(card);
    });
  }

  async function markAcked(id) {
    state.acked.add(id);
    writeJSON(KEY.acked, Array.from(state.acked));
    try {
      await api("/api/muse-chat/ack", { method: "POST", body: { id } });
    } catch (error) {
      if (error.status !== 401) {
        state.acked.delete(id);
        writeJSON(KEY.acked, Array.from(state.acked));
      }
    }
  }

  function updateDirectStatus() {
    const line = $("#direct-status");
    const waiting = state.directItems.filter((item) => !item.reply).length;
    if (waiting > 0) {
      line.textContent = `다음 답변을 기다려요 · ${waiting}건 · 25초마다 확인`;
      line.classList.add("is-waiting");
    } else {
      line.textContent = "25초마다 답을 확인해요";
      line.classList.remove("is-waiting");
    }
  }

  async function pollDirect() {
    if (!state.token) return;
    const ids = state.directItems
      .filter((item) => !item.reply)
      .map((item) => item.id)
      .join(",");
    if (!ids) {
      updateDirectStatus();
      return;
    }
    try {
      const data = await api("/api/muse-chat/replies", { params: { ids } });
      let changed = false;
      (data.items || []).forEach((row) => {
        const item = state.directItems.find((candidate) => candidate.id === row.id);
        if (item && !item.reply) {
          item.reply = row.reply || "";
          item.repliedAt = row.replied_at || "";
          changed = true;
        }
      });
      if (changed) {
        persistDirect();
        renderDirect();
        toast("답변이 도착했어요");
      }
    } catch (error) {
      if (error.status !== 401) {
        const line = $("#direct-status");
        line.textContent = "확인에 실패했어요 · 다음 25초에 다시 시도";
        line.classList.add("is-waiting");
      }
    }
    updateDirectStatus();
  }

  async function sendDirect(event) {
    event.preventDefault();
    const input = $("#direct-input");
    const text = input.value.trim();
    if (!text || state.busy.direct) return;

    state.busy.direct = true;
    const button = $("#direct-form .send-btn");
    button.disabled = true;
    try {
      const data = await api("/api/muse-chat/send", {
        method: "POST",
        body: { message: text, target: state.directTarget, meeting_turns: 1, source: "web" },
      });
      state.directItems.push({
        id: data.item.id,
        message: text,
        target: state.directTarget,
        createdAt: data.item.created_at,
        reply: "",
      });
      persistDirect();
      renderDirect();
      updateDirectStatus();
      input.value = "";
      autoGrow(input);
      $("#direct-scroll").scrollTop = 0;
      pollDirect();
    } catch (error) {
      if (error.status !== 401) toast(error.message);
    } finally {
      state.busy.direct = false;
      button.disabled = false;
    }
  }

  // ── 에이전트 채팅방 ────────────────────────────────────
  function meetingBadgeText(item) {
    const parsed = parseMeeting(item.message);
    if (!parsed) return "";
    return `회의 ${parsed.turn}/${parsed.max}`;
  }

  function myBubble(text, badge) {
    const row = el("div", "msg me");
    row.append(el("span", "avatar me", AVATAR.me));
    const body = el("div", "msg-body");
    body.append(el("span", "msg-name", "나"));
    body.append(el("div", "bubble me", text));
    const meta = el("div", "msg-meta");
    if (badge) meta.append(el("span", "api-badge", badge));
    body.append(meta);
    row.append(body);
    return row;
  }

  function aiBubble(item, badge) {
    const speaker = SPEAKER_OF_SOURCE[item.source] || "muse";
    const row = el("div", "msg");
    row.append(el("span", `avatar ${speaker}`, AVATAR[speaker]));
    const body = el("div", "msg-body");
    body.append(el("span", "msg-name", LABEL[speaker]));
    body.append(el("div", `bubble ${speaker}`, item.reply));
    const meta = el("div", "msg-meta");
    if (badge) meta.append(el("span", "api-badge", badge));
    const time = clock(item.replied_at);
    if (time) meta.append(el("span", "api-badge", time));
    body.append(meta);
    row.append(body);
    return row;
  }

  function typingBubble(item, badge) {
    const speaker = SPEAKER_OF_SOURCE[item.source] || "muse";
    const row = el("div", "msg");
    row.append(el("span", `avatar ${speaker}`, AVATAR[speaker]));
    const body = el("div", "msg-body");
    body.append(el("span", "msg-name", LABEL[speaker]));
    const bubble = el("div", `bubble ${speaker}`);
    const dots = el("span", "typing");
    dots.append(el("i"), el("i"), el("i"));
    bubble.append(dots);
    body.append(bubble);
    if (badge) {
      const meta = el("div", "msg-meta");
      meta.append(el("span", "api-badge", badge));
      body.append(meta);
    }
    row.append(body);
    return row;
  }

  function relayBadge(item) {
    const parsed = parseMeeting(item.message);
    const speaker = SPEAKER_OF_SOURCE[item.source] || "muse";
    const where = item.status === "pending" ? `${LABEL[speaker]}에게 전달 중` : `${LABEL[speaker]} 답변`;
    const badge = el("div", "relay-badge");
    badge.append(el("span", "accent", `🤝 회의 ${parsed.turn}/${parsed.max}`), document.createTextNode(` · ${where}`));
    return badge;
  }

  function tidyCutoff() {
    if (!state.tidyStack.length) return "";
    return String(state.tidyStack[state.tidyStack.length - 1].cutoff || "");
  }

  function renderFeed() {
    const feedEl = $("#room-feed");
    const nearBottom = feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 120;
    feedEl.textContent = "";

    const cutoff = tidyCutoff();
    const visible = cutoff ? state.feed.filter((item) => String(item.created_at) > cutoff) : state.feed.slice();
    const hidden = state.feed.length - visible.length;

    if (!state.feed.length) {
      const empty = el("p", "empty-note");
      empty.id = "room-empty";
      empty.append(
        document.createTextNode("아직 대화가 없어요. 아래에서 "),
        el("strong", null, "자동 회의"),
        document.createTextNode("를 골라 주제를 보내면 뮤즈와 피클이 번갈아 답합니다."),
      );
      feedEl.append(empty);
    } else {
      if (hidden > 0) {
        feedEl.append(el("div", "tidy-summary", `이전 대화 ${hidden}건 정리됨 · 되돌리기로 복원`));
      }
      visible.forEach((item) => {
        const parsed = parseMeeting(item.message);
        const isMeeting = Boolean(item.meeting_id);
        const badge = isMeeting ? meetingBadgeText(item) : "";

        if (isMeeting && parsed && parsed.turn === 1) {
          feedEl.append(myBubble(parsed.topic, `주제 · ${parsed.max}턴`));
        } else if (isMeeting && parsed) {
          feedEl.append(relayBadge(item));
        } else {
          feedEl.append(myBubble(item.message, "1회 질문"));
        }

        if (item.reply) feedEl.append(aiBubble(item, badge));
        else feedEl.append(typingBubble(item, badge));
      });
    }

    $("#untidy-btn").disabled = state.tidyStack.length === 0;
    if (nearBottom) feedEl.scrollTop = feedEl.scrollHeight;
    updateRoomStatus();
    updateRoomBadge();
  }

  function updateRoomBadge() {
    const pending = state.feed.filter((item) => item.status === "pending").length;
    const badge = $("#room-badge");
    badge.hidden = pending === 0;
    badge.textContent = String(pending);
  }

  function updateRoomStatus() {
    const line = $("#room-status");
    const pending = state.feed.filter((item) => item.status === "pending").length;
    if (pending > 0) {
      line.textContent = `다음 답변을 기다려요 · 대기 ${pending}건`;
      line.classList.add("is-waiting");
    } else if (state.feed.length) {
      line.textContent = "새 답변이 오면 28초 안에 보여 드려요";
      line.classList.remove("is-waiting");
    } else {
      line.textContent = "다음 답변을 기다려요";
      line.classList.remove("is-waiting");
    }
  }

  async function syncFeed(options = {}) {
    const { quiet = true } = options;
    if (!state.token) return;
    try {
      const data = await api("/api/agent-chat/feed", { params: { limit: 100 } });
      state.feed = Array.isArray(data.items) ? data.items : [];
      state.feedAt = new Date();
      renderFeed();
      const when = state.feedAt.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
      $("#room-sync-note").textContent = `마지막 동기화 ${when} · 28초마다`;
    } catch (error) {
      if (error.status === 401) return;
      $("#room-sync-note").textContent = "동기화 실패 · 잠시 뒤 다시 시도해요";
      if (!quiet) toast(error.message);
    }
  }

  function tidy() {
    if (state.feed.length < 2) {
      toast("정리할 이전 대화가 없어요");
      return;
    }
    const cutoffItem = state.feed[state.feed.length - 2];
    state.tidyStack.push({ cutoff: String(cutoffItem.created_at), at: new Date().toISOString() });
    writeJSON(KEY.tidy, state.tidyStack);
    renderFeed();
    toast("이전 대화를 접었어요 · 화면에서만");
  }

  function untidy() {
    if (!state.tidyStack.length) return;
    state.tidyStack.pop();
    writeJSON(KEY.tidy, state.tidyStack);
    renderFeed();
    toast("정리를 되돌렸어요");
  }

  async function sendRoom(event) {
    event.preventDefault();
    const input = $("#room-input");
    const text = input.value.trim();
    if (!text || state.busy.room) return;

    const isMeeting = state.mode === "meeting";
    state.busy.room = true;
    const button = $("#room-form .send-btn");
    button.disabled = true;
    try {
      const body = isMeeting
        ? { message: text, meeting_turns: state.turns, target: "muse", source: "agent-room" }
        : { message: text, meeting_turns: 1, target: state.roomTarget, source: "agent-room" };
      await api("/api/muse-chat/send", { method: "POST", body });
      input.value = "";
      autoGrow(input);
      if (isMeeting) state.tidyStack = [];
      writeJSON(KEY.tidy, state.tidyStack);
      toast(isMeeting ? `${state.turns}턴 회의를 열었어요` : "질문을 보냈어요");
      await syncFeed({ quiet: false });
      $("#room-feed").scrollTop = $("#room-feed").scrollHeight;
    } catch (error) {
      if (error.status !== 401) toast(error.message);
    } finally {
      state.busy.room = false;
      button.disabled = false;
    }
  }

  // ── 모드/턴 UI ─────────────────────────────────────────
  function placeholderText() {
    if (state.mode === "single") {
      return state.roomTarget === "pickle"
        ? "피클AI에게 한 번만 물어볼 내용을 적어 주세요"
        : "메타 뮤즈에게 한 번만 물어볼 내용을 적어 주세요";
    }
    if (state.turns === 6) return "회의 주제를 적어 주세요 (6턴 · 세 번씩 주고받기)";
    if (state.turns === 8) return "회의 주제를 적어 주세요 (8턴 · 네 번씩 주고받기)";
    return "회의 주제를 적어 주세요 (4턴 · 뮤즈 → 피클 → 뮤즈 → 피클)";
  }

  function hintText() {
    if (state.mode === "single") {
      return "1회 질문: 회의를 열지 않고 한 번만 답을 받아요. 상대는 위에서 고른 AI입니다.";
    }
    if (state.turns === 6) return "6턴: 기획 → 실행 → 검증 → 보완 → 리스크 점검 → 정리 · 15분쯤 걸려요";
    if (state.turns === 8) return "8턴: 기획부터 최종 정리까지 네 번씩 · 깊게 볼 때 · 20분쯤 걸려요";
    return "4턴: 뮤즈 기획 → 피클 실행안 → 뮤즈 보완 → 마지막 정리 · 보통 10분쯤 걸려요";
  }

  function applyRoomControls() {
    $$(".mode").forEach((button) => {
      const active = button.dataset.mode === state.mode;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
    $("#turns-row").hidden = state.mode !== "meeting";
    $("#room-target-wrap").hidden = state.mode !== "single";
    $("#room-target").value = state.roomTarget;
    $$(".pill").forEach((button) => {
      const active = Number(button.dataset.turns) === state.turns;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
    $("#room-input").placeholder = placeholderText();
    $("#room-hint").textContent = hintText();
  }

  function applyDirectControls() {
    $$(".target").forEach((button) => {
      const active = button.dataset.target === state.directTarget;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-checked", active ? "true" : "false");
    });
  }

  // 입력창 높이 자동 조절(최대 132px)
  function autoGrow(input) {
    if (!input || !input.style) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight || 0, 132)}px`;
  }

  // ── 폴링 ───────────────────────────────────────────────
  function startPolling() {
    stopPolling();
    state.timers.direct = setInterval(pollDirect, DIRECT_POLL_MS);
    state.timers.room = setInterval(() => {
      if (state.tab === "room") syncFeed();
    }, ROOM_POLL_MS);
  }

  function stopPolling() {
    if (state.timers.direct) clearInterval(state.timers.direct);
    if (state.timers.room) clearInterval(state.timers.room);
    state.timers.direct = null;
    state.timers.room = null;
  }

  async function enterApp() {
    showMain();
    applyDirectControls();
    applyRoomControls();
    setTab(state.tab);
    renderDirect();
    updateDirectStatus();
    renderFeed();
    startPolling();
    try {
      await api("/api/auth/session");
    } catch (error) {
      return; // 401 이면 handleSessionExpired 가 로그인 화면으로 돌린다
    }
    pollDirect();
    if (state.tab === "room") syncFeed({ quiet: false });
  }

  // ── 이벤트 연결 ────────────────────────────────────────
  function bindEvents() {
    $$(".tab").forEach((button) => {
      button.addEventListener("click", () => setTab(button.dataset.tab));
    });

    $("#logout-btn").addEventListener("click", logout);

    $$(".target").forEach((button) => {
      button.addEventListener("click", () => {
        state.directTarget = button.dataset.target === "pickle" ? "pickle" : "muse";
        writeSession(KEY.directTarget, state.directTarget);
        applyDirectControls();
      });
    });

    $("#direct-form").addEventListener("submit", sendDirect);

    $("#room-form").addEventListener("submit", sendRoom);

    $$(".mode").forEach((button) => {
      button.addEventListener("click", () => {
        state.mode = button.dataset.mode === "single" ? "single" : "meeting";
        writeSession(KEY.mode, state.mode);
        applyRoomControls();
      });
    });

    $$(".pill").forEach((button) => {
      button.addEventListener("click", () => {
        const turns = Number(button.dataset.turns);
        state.turns = TURN_CHOICES.includes(turns) ? turns : 4;
        writeSession(KEY.turns, state.turns);
        applyRoomControls();
      });
    });

    $("#room-target").addEventListener("change", (event) => {
      state.roomTarget = event.target.value === "pickle" ? "pickle" : "muse";
      writeSession(KEY.roomTarget, state.roomTarget);
      applyRoomControls();
    });

    $("#tidy-btn").addEventListener("click", tidy);
    $("#untidy-btn").addEventListener("click", untidy);

    // Enter 전송(Shift+Enter 줄바꿈) + 높이 자동 조절
    ["#direct-input", "#room-input"].forEach((selector) => {
      const input = $(selector);
      input.addEventListener("input", () => autoGrow(input));
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          input.closest("form").requestSubmit();
        }
      });
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible" || !state.token) return;
      pollDirect();
      if (state.tab === "room") syncFeed();
    });
  }

  // ── 시작 ───────────────────────────────────────────────
  async function bootstrap() {
    bindEvents();
    applyRoomControls();
    applyDirectControls();

    if (!IS_CONFIGURED) {
      showLogin("");
      renderSetupNotice();
      return;
    }

    if (state.token) {
      try {
        await api("/api/auth/session");
        enterApp();
        return;
      } catch (error) {
        if (error.status !== 401) {
          showLogin("세션을 확인하지 못했어요. 다시 로그인해 주세요.");
        }
        return;
      }
    }

    showLogin("");
    initGoogleSignIn();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootstrap);
  } else {
    bootstrap();
  }
})();
