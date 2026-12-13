/* AI 비서실 프론트 설정
 * ─ 여기에는 비밀값을 절대 넣지 않습니다. (이 파일은 공개 깃허브 페이지로 배포됩니다)
 * ─ 채울 값은 두 개뿐입니다.
 *   1) GOOGLE_CLIENT_ID : Google Cloud > API 및 서비스 > 사용자 인증 정보 > OAuth 클라이언트 ID
 *   2) RELAY_URL        : Render 에 올린 ai-office-relay 주소 (끝에 / 없이)
 * ─ Render 쪽 대시보드의 ALLOWED_ORIGINS 에 이 페이지의 주소(예: https://아이디.github.io)를 넣어야 합니다.
 * ─ 세션 토큰은 sessionStorage 에만 저장되고 서버(구글)로만 전송됩니다.
 */
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "813533955373-mjm4tcao3rh3jhmstner4f5jgijg86tn.apps.googleusercontent.com",
  RELAY_URL: "https://ai-office-relay-c3mc.onrender.com",
};
