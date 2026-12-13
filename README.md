# AI 비서실 웹 (ai-office-web)

피클AI · 메타 뮤즈 · 내가 같은 방에서 말하는 정적 사이트입니다. **GitHub Pages(Public)** 에 올립니다.
서버가 없고 `ai-office-relay` 의 API만 부릅니다. **비밀값은 이 폴더에 절대 넣지 않습니다.**

```
index.html   화면 구조
styles.css   모바일 우선 스타일 (390px 기준, 넓은 화면은 가운데 720px 카드)
app.js       로그인 게이트 · 폴링 · 말풍선 렌더 · 정리/되돌리기
config.js    ★ 채울 값 두 개 (GOOGLE_CLIENT_ID, RELAY_URL)
```

## 화면

1. **로그인 게이트** — 구글 로그인(GSI). 성공하면 세션 토큰을 `sessionStorage` 에만 저장합니다
   (탭을 닫으면 사라짐). 어떤 요청이든 `401` 이면 로그아웃 화면으로 돌아갑니다.
2. **비서실 지시** — 대상(메타 뮤즈 / 피클AI)을 고르고 **1회 질문**. 25초마다 답을 확인하고,
   답이 화면에 뜨는 즉시 `ack` 를 보냅니다.
3. **에이전트 채팅방** — 28초마다 피드를 동기화합니다.
   - 나 = 오른쪽 노랑(`#FEE500`), 피클AI = 왼쪽 민트, 메타 뮤즈 = 왼쪽 연보라 (아바타·이름·말풍선 분리)
   - 1턴 머리말 `[자동 회의 n/m] 주제:` 는 떼고 **주제 원문만** 내 말풍선으로 보여 줍니다
   - 2턴 이후 중계문은 노란 말풍선 대신 **가운데 한 줄 배지** `🤝 회의 2/4 · 피클AI에게 전달 중`
   - 입력창 위 `💬 1회 질문` / `🤝 자동 회의` 토글 + `4턴` / `6턴` / `8턴` 알약(기본 4턴).
     선택은 `sessionStorage` 에 저장되고, 턴 수에 맞춰 placeholder·안내 문구가 바뀝니다
   - 메시지마다 `회의 n/N` 배지, 상태줄 `다음 답변을 기다려요`
   - `정리` / `되돌리기` 는 **화면에서만** 동작합니다(서버·ack 에 영향 없음)

## 채울 값 (config.js)

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-xxxx.apps.googleusercontent.com",
  RELAY_URL: "https://ai-office-relay.onrender.com",
};
```

- `GOOGLE_CLIENT_ID` — Google Cloud > API 및 서비스 > 사용자 인증 정보 > **OAuth 클라이언트 ID(웹 애플리케이션)**
  - 승인된 JavaScript 원본에 배포 주소를 넣습니다: `https://<아이디>.github.io`
- `RELAY_URL` — Render 에 올린 릴레이 주소 (끝 `/` 없이)
- Render 대시보드의 `ALLOWED_ORIGINS` 에도 같은 주소(`https://<아이디>.github.io`)를 넣어야 CORS 가 통과합니다.

## GitHub Pages 배포

```bash
git init
git add index.html styles.css app.js config.js
git commit -m "AI 비서실 웹"
git branch -M main
git remote add origin https://github.com/<아이디>/ai-office-web.git
git push -u origin main
```

저장소 → Settings → Pages → Source: **Deploy from a branch** → Branch: `main` / `/ (root)` → Save.
잠시 뒤 `https://<아이디>.github.io/ai-office-web/` 에서 열립니다.
(사용자 페이지 저장소 `<아이디>.github.io` 를 쓴다면 주소는 `https://<아이디>.github.io/`)

## 확인할 것

- 로그인 후 새로고침하면 세션이 유지됩니다(같은 탭). 탭을 닫으면 다시 로그인해야 합니다.
- 허용되지 않은 구글 계정은 `403` 으로 막힙니다(서버 `ALLOWED_EMAILS`).
- 휴대폰(390px)에서 채팅방이 아래 입력창까지 한 화면에 들어오고, 말풍선이 가로로 넘치지 않습니다.
