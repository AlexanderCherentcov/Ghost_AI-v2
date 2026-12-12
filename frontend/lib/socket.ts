// Выводим WS URL из API URL: https:// → wss://, http:// → ws://
// Если явно задан NEXT_PUBLIC_WS_URL — используем его, иначе выводим автоматически.
function getWsUrl(): string {
  if (process.env.NEXT_PUBLIC_WS_URL) return process.env.NEXT_PUBLIC_WS_URL;
  const api = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
  return api.replace(/^https:\/\//, 'wss://').replace(/^http:\/\//, 'ws://');
}
const WS_URL = getWsUrl();

export interface WSChunk {
  type: 'token' | 'done' | 'error' | 'title';
  data?: string;
  tokensCost?: number;
  cacheHit?: boolean;
  title?: string;
  chatId?: string;
  code?: string;
  message?: string;
  // Id модели из реестра, которая реально ответила (chat.ts:usedSpecId) — только
  // на 'done', для мгновенной аватар-анимации без ожидания перезагрузки истории.
  model?: string;
}

export interface WSMessage {
  chatId: string;
  // id модели из реестра (backend/src/config/models.ts), 'auto' по умолчанию.
  model: string;
  prompt: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  // TODO: перенести в WS-хендшейк
  jwt: string;
  imageUrl?: string;    // base64 data URL прикреплённого изображения
  fileContent?: string; // извлечённый текст документа
  fileName?: string;    // исходное имя файла
  fileLang?: string;    // язык для code-fence (js, python, …)
}

let ws: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
// true после disconnectWS() (выход из аккаунта): onclose приходит асинхронно, уже ПОСЛЕ того,
// как disconnectWS погасил таймер, — раньше он тут же заводил новый и сокет было не отключить.
let intentionalClose = false;
// Пауза между переподключениями растёт вдвое до потолка: при лежащем API фиксированные 3 с
// давали ~20 запросов в минуту с каждой вкладки. Сбрасывается, когда соединение открылось.
const RECONNECT_BASE_MS = 3_000;
const RECONNECT_MAX_MS = 60_000;
let reconnectAttempts = 0;
// [H-07] флаг aborted: если true, входящие токен-чанки игнорируются
let aborted = false;
const listeners = new Set<(chunk: WSChunk) => void>();

export function connectWS(): WebSocket {
  // CONNECTING тоже берём как есть. На телефоне отправка часто приходит, пока
  // сокет ещё открывается. Новый сокет рядом бросал первый, и сообщение уходило
  // в соединение, которое сразу закрывалось.
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return ws;

  // [H-08] Очищаем таймер переподключения перед созданием нового соединения
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }

  intentionalClose = false;
  const socket = new WebSocket(`${WS_URL}/api/chat/stream`);
  ws = socket;

  // [H-15] Таймаут соединения — закрываем, если не открылось за 10 секунд
  const connectTimeout = setTimeout(() => {
    if (socket.readyState !== WebSocket.OPEN) {
      console.warn('[WS] Connection timeout');
      socket.close();
    }
  }, 10_000);

  socket.addEventListener('open', () => {
    clearTimeout(connectTimeout);
    reconnectAttempts = 0;
  }, { once: true });

  socket.onmessage = (event) => {
    try {
      const chunk = JSON.parse(event.data) as WSChunk;
      // [H-07] Если стрим прерван, игнорируем входящие токен-чанки
      if (aborted && chunk.type === 'token') return;
      // [H-07] Сбрасываем флаг aborted, когда сервер шлёт done/error
      if (chunk.type === 'done' || chunk.type === 'error') aborted = false;
      // Фоновое обновление заголовка — обновляем стор чатов напрямую, слушателей уведомлять не нужно
      if (chunk.type === 'title' && chunk.chatId && chunk.title) {
        import('@/store/chat.store').then(({ useChatStore }) => {
          useChatStore.getState().updateChat(chunk.chatId!, { title: chunk.title });
        }).catch(() => {});
        return;
      }
      listeners.forEach((l) => l(chunk));
    } catch {}
  };

  socket.onclose = () => {
    clearTimeout(connectTimeout);
    // Сокет уже мог быть заменён новым — не трогаем чужое состояние.
    if (ws === socket) ws = null;
    if (intentionalClose) return;
    const delay = Math.min(RECONNECT_BASE_MS * 2 ** reconnectAttempts, RECONNECT_MAX_MS);
    reconnectAttempts++;
    reconnectTimer = setTimeout(() => connectWS(), delay);
  };

  socket.onerror = (err) => {
    console.error('[WS] Error', err);
  };

  return socket;
}

export function disconnectWS() {
  intentionalClose = true;
  reconnectAttempts = 0;
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  ws?.close();
  ws = null;
}

// Таймауты зависания стрима:
//   65с — не пришёл первый токен. У OpenRouter на это есть 60с, клиентские 30с
//   обрывали ответ и показывали «Сбой соединения», пока сервер ещё ждал модель.
//   20с — нет нового токена после предыдущего (стрим замер посередине)
const STALL_BEFORE_FIRST = 65_000;
const STALL_AFTER_TOKEN  = 20_000;
let abortResetTimer: ReturnType<typeof setTimeout> | null = null;

export function sendMessage(msg: WSMessage): Promise<{ tokensCost: number; cacheHit: boolean; title?: string; model?: string }> {
  return new Promise((resolve, reject) => {
    // Сброс до отправки. Иначе отмена прошлого ответа оставляет aborted=true,
    // новые токены выбрасываются, и через таймаут снова «Сбой соединения».
    aborted = false;
    if (abortResetTimer) { clearTimeout(abortResetTimer); abortResetTimer = null; }

    const payload = JSON.stringify({ ...msg, requestId: `${msg.chatId}-${Date.now()}-${Math.random()}` });
    let firstTokenReceived = false;
    let sent = false;
    let settled = false;
    let attempt = 0;
    let stallTimer: ReturnType<typeof setTimeout> | null = null;
    let connectTimer: ReturnType<typeof setTimeout> | null = null;
    let activeSocket: WebSocket | null = null;

    const cleanup = () => {
      listeners.delete(handler);
      if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; }
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
      activeSocket?.removeEventListener('close', onSocketClose);
    };

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };

    const failTimeout = () => {
      aborted = true;
      finish(() => reject(Object.assign(
        new Error('Нет ответа от сервера, попробуйте ещё раз'),
        { code: 'STREAM_TIMEOUT' },
      )));
    };

    function armStall() {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(failTimeout, firstTokenReceived ? STALL_AFTER_TOKEN : STALL_BEFORE_FIRST);
    }

    const handler = (chunk: WSChunk) => {
      if (chunk.type === 'token') {
        firstTokenReceived = true;
        armStall();
      } else if (chunk.type === 'done') {
        finish(() => resolve({
          tokensCost: chunk.tokensCost ?? 0,
          cacheHit: chunk.cacheHit ?? false,
          title: chunk.title,
          model: chunk.model,
        }));
      } else if (chunk.type === 'error') {
        finish(() => reject(Object.assign(new Error(chunk.message ?? chunk.code ?? 'WS error'), { code: chunk.code })));
      }
    };

    // Пока сообщение не ушло, обрыв сокета — повод открыть его ещё раз.
    // После отправки повторно не шлём: сервер уже мог списать Caspers.
    function onSocketClose() {
      if (settled || sent) return;
      if (attempt < 1) {
        attempt += 1;
        activeSocket?.removeEventListener('close', onSocketClose);
        dispatch();
        return;
      }
      failTimeout();
    }

    function dispatch() {
      const socket = connectWS();
      activeSocket = socket;
      socket.addEventListener('close', onSocketClose);

      const sendPayload = () => {
        if (settled || sent) return;
        if (socket.readyState !== WebSocket.OPEN) {
          onSocketClose();
          return;
        }
        socket.send(payload);
        sent = true;
        if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
        armStall();
      };

      if (socket.readyState === WebSocket.OPEN) {
        sendPayload();
        return;
      }

      socket.addEventListener('open', sendPayload, { once: true });
      if (connectTimer) clearTimeout(connectTimer);
      connectTimer = setTimeout(() => {
        if (!sent && !settled && socket.readyState !== WebSocket.OPEN) socket.close();
      }, 12_000);
    }

    listeners.add(handler);
    dispatch();
  });
}

export function onToken(callback: (chunk: WSChunk) => void): () => void {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

// Прерывает текущий стрим — выставляет aborted, чтобы дальнейшие токен-чанки игнорировались,
// затем рассылает синтетический 'done', чтобы промис резолвился немедленно.
// Примечание: сервер продолжает генерацию — отменить её через WS нельзя.
// [H-07]
export function abortStream() {
  aborted = true;
  const abortChunk: WSChunk = { type: 'done', tokensCost: 0, cacheHit: false };
  listeners.forEach((l) => l(abortChunk));

  // Флаг aborted сбрасывается естественно, когда придёт РЕАЛЬНЫЙ done/error от
  // бэкенда для отменённого стрима (ws.onmessage выше) — но сервер не обязан
  // его прислать (обрыв соединения, рестарт бэкенда, переподключение WS) и
  // тогда aborted остаётся true НАВСЕГДА: все следующие сообщения в этом чате
  // молча теряют входящие токены (chunk.type==='token' игнорируется), стрим
  // виснет до штатного STALL_BEFORE_FIRST/STALL_AFTER_TOKEN и падает с
  // "Нет ответа от сервера" — хотя реальный ответ просто выбрасывался этим
  // фильтром. Короткий грейс-период — подстраховка на этот случай, не
  // полагаемся только на то, что сервер обязательно пришлёт свой done/error.
  if (abortResetTimer) clearTimeout(abortResetTimer);
  abortResetTimer = setTimeout(() => { aborted = false; }, 5000);
}
