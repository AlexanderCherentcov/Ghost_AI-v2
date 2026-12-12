'use client';

import { useEffect, useCallback, useState, useRef } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { api, ensureFreshAccessToken, type Message } from '@/lib/api';
import { useAuthStore } from '@/store/auth.store';
import { useChatStore } from '@/store/chat.store';
import { connectWS, onToken, abortStream, type WSChunk } from '@/lib/socket';
import { ChatWindow } from '@/components/chat/ChatWindow';
import { InputBar, type ChatMode, type VideoOptions, type MusicMode } from '@/components/chat/InputBar';
import { useToast } from '@/components/ui/Toast';
import { LimitPopup, type LimitType, type UpgradeInfo } from '@/components/ui/LimitPopup';
import { getFileCategory } from '@/components/chat/InputBar';
import { REF_KEYWORDS, isImageEditRequest, extractImagePrompt } from '@/lib/image-intent';

// Совпадает с DEFAULT_VIDEO_MODEL_ID в backend/src/config/models.ts — используется,
// только когда видео запускается без явно выбранной модели (старая сессия в sessionStorage).
const DEFAULT_VIDEO_MODEL_ID = 'kling-v2.5';

async function resizeImageToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = (e) => {
      const img = new Image();
      img.onerror = reject;
      img.onload = () => {
        const MAX = 800;
        const ratio = Math.min(MAX / img.width, MAX / img.height, 1);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * ratio);
        canvas.height = Math.round(img.height * ratio);
        canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.72));
      };
      img.src = e.target!.result as string;
    };
    reader.readAsDataURL(file);
  });
}

// Патчит сообщение-плейсхолдер результатом job'а (готовое изображение/видео/трек
// или текст ошибки). Раньше это было `current.map(m => m.id === placeholderId ? ... : m)`,
// продублированное в 4 обработчиках генерации + логике возобновления после
// перезагрузки — если к моменту завершения job'а плейсхолдера уже нет в сторе
// (стор мог быть перезаписан из другого источника, пока шёл опрос), .map() по
// отсутствующему id молча ничего не делал и готовый результат генерации терялся
// НАВСЕГДА, без ошибки и следа — ровно то, что произошло на проде 24.08 (картинка
// сгенерировалась, но не появилась в чате). Теперь при отсутствии плейсхолдера
// результат просто добавляется как новое сообщение вместо того, чтобы пропасть.
function patchOrAppendMessage(placeholder: Message, patch: Partial<Message>) {
  const current = useChatStore.getState().messages;
  const found = current.some((m) => m.id === placeholder.id);
  if (found) {
    useChatStore.getState().setMessages(current.map((m) => (m.id === placeholder.id ? { ...m, ...patch } : m)));
  } else {
    console.warn(`[Chat] Плейсхолдер ${placeholder.id} пропал из стора — добавляю результат генерации заново`);
    useChatStore.getState().addMessage({ ...placeholder, ...patch });
  }
}

// Раньше при сбое (таймаут стрима, недоступен провайдер) пользователь видел только тост,
// который мог не заметить, — сообщение оставалось в чате без всякого ответа и выглядело как
// «зависло». Теперь сбой ещё и пишется прямо в переписку — по прямому запросу Александра
// после реального инцидента (лежал прокси до ИИ-провайдеров).
async function recoverSavedAnswer(chatId: string, prompt: string): Promise<Message | null> {
  try {
    const { messages } = await api.chats.messages(chatId, undefined, true);
    const wanted = prompt.trim();
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role !== 'user' || m.content.trim() !== wanted) continue;
      const next = messages[i + 1];
      if (next?.role === 'assistant' && next.content.trim()) return next;
      return null;
    }
    return null;
  } catch {
    return null;
  }
}

function addFailureMessage(text: string) {
  useChatStore.getState().addMessage({
    id: `msg-${Date.now()}-fail`,
    role: 'assistant',
    content: `⚠️ ${text}`,
    mode: 'chat',
    tokensCost: 0,
    cacheHit: false,
    mediaUrl: null,
    createdAt: new Date().toISOString(),
  });
}

async function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = (e) => resolve(e.target!.result as string);
    reader.readAsText(file, 'utf-8');
  });
}

export default function ChatConversationPage() {
  const pathname = usePathname();
  // В статическом экспорте все маршруты /chat/* отдаются из /chat/index/index.html,
  // поэтому params.id всегда равен 'index'. Настоящий ID чата читаем из URL браузера.
  const segments = pathname.split('/').filter(Boolean);
  const id = segments[segments.length - 1] || 'index';
  const router = useRouter();
  const { user, accessToken } = useAuthStore();
  const loadedChatIdRef = useRef<string | null>(null);
  const { show: showToast } = useToast();
  const {
    messages, setMessages, addMessage, appendStreamToken,
    commitStream, setStreaming, isStreaming,
    setActiveChat, chats, model, setModel,
  } = useChatStore();

  const [limitType, setLimitType] = useState<LimitType>(null);
  const [upgradeInfo, setUpgradeInfo] = useState<UpgradeInfo | null>(null);
  const [fillPrompt, setFillPrompt] = useState('');
  const [generatingImage, setGeneratingImage] = useState(false);
  const [generatingVideo, setGeneratingVideo] = useState(false);
  const [generatingMusic, setGeneratingMusic] = useState(false);
  const [messagesReady, setMessagesReady] = useState(false);
  const [chatMode, setChatMode] = useState<ChatMode>('chat');
  // Восстанавливаем последний режим композера ПОСЛЕ монтирования, не в
  // initial-state лениво — иначе серверный рендер (дефолт 'chat') разойдётся с
  // клиентским (значение из localStorage) и будет hydration mismatch. Раньше
  // chatMode нигде не сохранялся вообще — любой рефреш откатывал на 'chat',
  // выглядело как самопроизвольное переключение с картинки/видео.
  useEffect(() => {
    const stored = localStorage.getItem('ghostline_last_chat_mode') as ChatMode | null;
    if (stored) setChatMode(stored);
  }, []);
  useEffect(() => {
    localStorage.setItem('ghostline_last_chat_mode', chatMode);
  }, [chatMode]);
  // Модель, выбранная на главной ДО создания этого чата (реле через sessionStorage,
  // см. auto-send ниже) — прокидывается в InputBar как presetImageModel/
  // presetVideoModel, иначе его собственное состояние imageModel/videoOptions
  // остаётся на дефолтной модели, и следующая генерация после первой (у которой
  // модель передавалась явным аргументом в handleGenerateImage/Video) уходит уже
  // не на ту модель, которую выбрал пользователь — выглядит как самопроизвольная смена.
  const [presetImageModel, setPresetImageModel] = useState<string | undefined>();
  const [presetVideoModel, setPresetVideoModel] = useState<string | undefined>();
  // Карта id→умеет-ли-видеть-картинки для чат-моделей — независимая проверка
  // ПРЯМО перед отправкой, дублирующая гард в InputBar. InputBar снимает
  // вложение реактивным useEffect при смене модели, но если он по какой-то
  // причине не успел сработать до клика "Отправить" (например модель сменилась
  // без явного клика — восстановление из persist), пользователь получал сырую
  // ошибку бэкенда вместо понятного тоста. Здесь — последний рубеж прямо в
  // точке отправки, видит самое свежее состояние `model`.
  const [chatVisionModels, setChatVisionModels] = useState<Set<string>>(new Set());
  useEffect(() => {
    api.payments.plans().then((data) => {
      setChatVisionModels(new Set(data.models.chat.filter((m) => m.capabilities?.vision).map((m) => m.id)));
    }).catch(() => {});
  }, []);
  const [dispatchResult, setDispatchResult] = useState<{ category: string; autoFill: Record<string, unknown> } | null>(null);
  const dispatchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Автозаголовок + обновление баланса — срабатывает после генерации картинки/видео/музыки
  const triggerAutoTitle = useCallback((prompt: string) => {
    // Обновляем баланс Caspers сразу, чтобы сайдбар обновился без перезагрузки страницы
    useAuthStore.getState().refreshUser();
    // Генерируем заголовок при первой генерации
    api.chats.autoTitle(id, prompt)
      .then(({ title }) => {
        if (title && title !== 'Новый чат') {
          useChatStore.getState().updateChat(id, { title });
        }
      })
      .catch(() => {});
  }, [id]);

  // Ref для предотвращения poll после unmount (H-09)
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // URL последнего сгенерированного изображения — для редактирования без повторной загрузки
  const lastGeneratedImageRef = useRef<string | null>(null);
  // Синхронные ref-guards против двойного запуска генерации (state-updates async, refs sync)
  const generatingVideoRef = useRef(false);
  const generatingMusicRef = useRef(false);
  // Кнопка "Стоп" во время генерации картинки/видео/музыки (в отличие от чата)
  // раньше не делала вообще ничего — onStop дёргал только abortStream()/
  // setStreaming(false), которые относятся к WS-чату, а image/video/music
  // генерируются через polling (см. handleGenerate*), у которого не было
  // никакого способа прерваться. Кнопка при этом ПОКАЗЫВАЛАСЬ (isStreaming=busy
  // включает все режимы) — то есть выглядела рабочей, а по факту не была.
  // Флаг проверяется в каждой итерации poll() — если выставлен, генерация
  // считается отменённой на клиенте (сама job на бэкенде всё равно доработает,
  // Caspers списаны — тот же принцип, что уже принят для чата: "сервер
  // продолжает генерацию, отменить её нельзя", здесь просто перестаём ждать).
  const genCancelledRef = useRef(false);
  // Предотвращает повторный auto-send для того же чата
  const autoSentChatRef = useRef<string | null>(null);

  // Загружаем сообщения + возобновляем незавершённую задачу генерации после перезагрузки страницы
  useEffect(() => {
    // Ждём accessToken — он живёт только в памяти и восстанавливается асинхронно
    // через вызов refreshToken в providers.tsx. Без этой проверки запрос
    // уйдёт раньше, чем токен будет готов, и получит 401.
    if (!accessToken) return;
    // Предотвращаем повторную загрузку для того же чата (например, при тихом обновлении токена в середине сессии).
    // Отслеживаем по ID, чтобы переключение на другой чат всегда вызывало повторную загрузку.
    if (loadedChatIdRef.current === id) return;
    loadedChatIdRef.current = id;
    setMessagesReady(false);
    localStorage.setItem('lastChatId', id);
    api.chats.messages(id)
      .then(({ messages }) => {
        setMessages(messages);
        setMessagesReady(true);

        // Восстанавливаем URL последней сгенерированной картинки, чтобы запросы редактирования сохраняли контекст после перезагрузки
        const lastImg = [...messages].reverse().find(
          (m) => m.role === 'assistant' && m.mode === 'vision' && m.mediaUrl && m.mediaUrl !== '__loading__'
        );
        if (lastImg?.mediaUrl) lastGeneratedImageRef.current = lastImg.mediaUrl;

        // Возобновляем незавершённую задачу генерации, если пользователь обновил страницу во время генерации
        const stored = localStorage.getItem(`pending_gen_${id}`);
        if (!stored) return;
        try {
          const { jobId, mode, prompt } = JSON.parse(stored) as { jobId: string; mode: 'vision' | 'reel' | 'sound'; prompt: string };
          // Раньше "уже готово" проверялось эвристикой по messages (любое сообщение
          // этого режима с реальным медиа) — в чате с несколькими прошлыми видео это
          // ложно срабатывало на СВЕЖЕЙ ещё не готовой генерации (совпадение по mode,
          // не по конкретному jobId), резюме тихо отменялось, индикатор не показывался.
          // Спрашиваем сам job по id — источник истины, а не гадаем по сообщениям.
          let placeholder: Message | null = null;

          const pollResume = async (): Promise<void> => {
            if (!mountedRef.current) return;
            const job = await api.generate.status(jobId);
            if (!mountedRef.current) return;
            if (job.status === 'done' && job.mediaUrl) {
              if (placeholder) {
                patchOrAppendMessage(placeholder, { content: prompt, mediaUrl: job.mediaUrl, tokensCost: 0, jobId, provider: job.modelId ?? undefined });
              }
              localStorage.removeItem(`pending_gen_${id}`);
            } else if (job.status === 'failed') {
              if (placeholder) patchOrAppendMessage(placeholder, { content: `Ошибка: ${job.error ?? 'не удалось создать'}`, mediaUrl: null });
              triggerAutoTitle(prompt);
              localStorage.removeItem(`pending_gen_${id}`);
            } else {
              if (!placeholder) {
                placeholder = {
                  id: `resumed-${Date.now()}`, role: 'assistant', content: '', mode,
                  tokensCost: 0, cacheHit: false, mediaUrl: '__loading__', createdAt: new Date().toISOString(),
                };
                useChatStore.getState().addMessage(placeholder);
                if (mode === 'vision') setGeneratingImage(true);
                else if (mode === 'reel') setGeneratingVideo(true);
                else setGeneratingMusic(true);
              }
              await new Promise((r) => setTimeout(r, mode === 'reel' || mode === 'sound' ? 3000 : 2000));
              return pollResume();
            }
          };
          pollResume().finally(() => { setGeneratingImage(false); setGeneratingVideo(false); setGeneratingMusic(false); });
        } catch {
          localStorage.removeItem(`pending_gen_${id}`);
        }
      })
      .catch(() => { localStorage.removeItem('lastChatId'); router.replace('/chat'); });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, accessToken]);

  // Подсветка активного чата в сайдбаре — отдельным эффектом от эффекта выше:
  // список chats грузится асинхронно (не в этом компоненте) и на момент первого
  // рендера после перезагрузки страницы обычно ещё пуст. Раньше поиск чата в
  // chats.find(...) стоял внутри эффекта с зависимостями [id, accessToken] —
  // на пустом списке ничего не находил и, что важнее, не перезапускался, когда
  // chats всё же догружался (chats не было в зависимостях) — подсветка молча
  // терялась до следующей смены чата.
  useEffect(() => {
    const chat = chats.find((c) => c.id === id);
    if (chat) setActiveChat(chat);
  }, [id, chats, setActiveChat]);

  // Автоотправка начального промта — ждёт загрузки истории (messagesReady), чтобы избежать гонки
  useEffect(() => {
    if (!messagesReady) return; // ждём загрузки истории перед автоотправкой
    if (autoSentChatRef.current === id) return; // для этого чата уже отправлено автоматически

    const initialPrompt      = sessionStorage.getItem('initialPrompt');
    const initialImagePrompt = sessionStorage.getItem('initialImagePrompt');
    const initialImageModel = sessionStorage.getItem('initialImageModel') ?? undefined;
    const initialImageAspectRatio = sessionStorage.getItem('initialImageAspectRatio') ?? undefined;
    const initialVideoPrompt = sessionStorage.getItem('initialVideoPrompt');
    const initialVideoOptionsRaw = sessionStorage.getItem('initialVideoOptions');
    let initialVideoOptions: VideoOptions | undefined;
    if (initialVideoOptionsRaw) {
      try { initialVideoOptions = JSON.parse(initialVideoOptionsRaw); } catch {}
    }
    const initialMusicPrompt = sessionStorage.getItem('initialMusicPrompt');
    const initialMusicMode = (sessionStorage.getItem('initialMusicMode') ?? 'short') as MusicMode;
    const initialMusicDuration = sessionStorage.getItem('initialMusicDuration') ? Number(sessionStorage.getItem('initialMusicDuration')) : undefined;
    const initialLyrics = sessionStorage.getItem('initialLyrics') ?? undefined;
    const initialSunoStyle = sessionStorage.getItem('initialSunoStyle') ?? undefined;
    const initialSunoTitle = sessionStorage.getItem('initialSunoTitle') ?? undefined;
    const initialSunoInstrumental = sessionStorage.getItem('initialSunoInstrumental') !== null ? sessionStorage.getItem('initialSunoInstrumental') !== 'false' : undefined;
    const initialImageUrl    = sessionStorage.getItem('initialImageUrl');
    const initialFileContent = sessionStorage.getItem('initialFileContent');
    const initialFileName    = sessionStorage.getItem('initialFileName');
    const initialFileLang    = sessionStorage.getItem('initialFileLang');
    const initialBinaryUrl   = sessionStorage.getItem('initialBinaryFileUrl');
    const initialFileMime    = sessionStorage.getItem('initialFileMime');

    const hasAny = initialPrompt || initialImagePrompt || initialVideoPrompt || initialMusicPrompt || initialImageUrl || initialFileContent || initialBinaryUrl;
    if (!hasAny) return;

    autoSentChatRef.current = id; // помечаем чат как автоотправленный до начала асинхронной работы
    ['initialPrompt','initialImagePrompt','initialImageModel','initialImageAspectRatio','initialVideoPrompt','initialVideoOptions','initialMusicPrompt','initialMusicMode','initialMusicDuration',
     'initialLyrics','initialSunoStyle','initialSunoTitle','initialSunoInstrumental',
     'initialImageUrl','initialFileContent','initialFileName','initialFileLang','initialBinaryFileUrl','initialFileMime',
    ].forEach((k) => sessionStorage.removeItem(k));

    (async () => {
      // Переключаем видимый режим композера ПЕРЕД генерацией — иначе страница
      // монтируется с дефолтным chatMode:'chat' (useState выше) и пилюли/UI
      // показывают чат, хотя реально уже идёт генерация картинки/видео/музыки:
      // пользователь выбрал режим на главной, но сюда, в новый чат,
      // выбор не долетал вообще (только сам промт/опции через sessionStorage).
      if (initialVideoPrompt) {
        setChatMode('video');
        if (initialVideoOptions?.videoModel) setPresetVideoModel(initialVideoOptions.videoModel);
        handleGenerateVideo(initialVideoPrompt, initialVideoOptions);
      } else if (initialMusicPrompt) {
        setChatMode('music');
        handleGenerateMusic(initialMusicPrompt, initialMusicMode, initialMusicDuration, initialSunoStyle, initialSunoTitle, initialSunoInstrumental, initialLyrics);
      } else if (initialImagePrompt) {
        setChatMode('images');
        if (initialImageModel) setPresetImageModel(initialImageModel);
        handleGenerateImage(initialImagePrompt, undefined, initialImageModel, initialImageAspectRatio);
      } else if (initialImageUrl) {
        const res = await fetch(initialImageUrl);
        const blob = await res.blob();
        const file = new File([blob], initialFileName ?? 'image.jpg', { type: 'image/jpeg' });
        handleSend(initialPrompt ?? '', file);
      } else if (initialBinaryUrl && initialFileName) {
        const res = await fetch(initialBinaryUrl);
        const blob = await res.blob();
        const file = new File([blob], initialFileName, { type: initialFileMime ?? '' });
        handleSend(initialPrompt ?? '', file);
      } else if (initialFileContent && initialFileName) {
        const blob = new Blob([initialFileContent], { type: 'text/plain' });
        const file = new File([blob], initialFileName, { type: 'text/plain' });
        handleSend(initialPrompt ?? '', file);
      } else {
        handleSend(initialPrompt ?? '');
      }
    })();
  }, [id, messagesReady]);

  // Подключаем WS
  useEffect(() => {
    connectWS();
    const unsub = onToken((chunk: WSChunk) => {
      if (chunk.type === 'token' && chunk.data) appendStreamToken(chunk.data);
    });
    return unsub;
  }, []);

  // ── Встроенная генерация изображений ──────────────────────────────────────────
  const handleGenerateImage = useCallback(async (prompt: string, sourceImageUrl?: string, model?: string, imageAspectRatio?: string) => {
    if (!accessToken || !messagesReady) return;
    genCancelledRef.current = false;
    setGeneratingImage(true);

    addMessage({
      id: `temp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: 'user',
      content: prompt,
      mode: 'vision',
      tokensCost: 0,
      cacheHit: false,
      mediaUrl: sourceImageUrl ?? null,
      createdAt: new Date().toISOString(),
    });

    const placeholder: Message = {
      id: `gen-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: 'assistant',
      content: '',
      mode: 'vision',
      tokensCost: 0,
      cacheHit: false,
      mediaUrl: '__loading__',
      createdAt: new Date().toISOString(),
    };
    addMessage(placeholder);

    try {
      const { jobId } = await api.generate.vision({ prompt, chatId: id, ...(sourceImageUrl ? { sourceImageUrl } : {}), ...(model ? { model } : {}), ...(imageAspectRatio ? { imageAspectRatio } : {}) });
      localStorage.setItem(`pending_gen_${id}`, JSON.stringify({ jobId, mode: 'vision', prompt }));

      const poll = async (): Promise<void> => {
        if (!mountedRef.current) return;
        if (genCancelledRef.current) {
          patchOrAppendMessage(placeholder, { content: 'Генерация остановлена', mediaUrl: null });
          return;
        }
        const job = await api.generate.status(jobId);
        if (!mountedRef.current) return;
        if (genCancelledRef.current) {
          patchOrAppendMessage(placeholder, { content: 'Генерация остановлена', mediaUrl: null });
          return;
        }
        if (job.status === 'done' && job.mediaUrl) {
          patchOrAppendMessage(placeholder, { content: prompt, mediaUrl: job.mediaUrl, tokensCost: 10, jobId, provider: job.modelId ?? undefined });
          lastGeneratedImageRef.current = job.mediaUrl;
          triggerAutoTitle(prompt);
          // Счётчик обновляется на бэкенде; локально баланс обновлять не нужно
        } else if (job.status === 'failed') {
          patchOrAppendMessage(placeholder, { content: `Ошибка: ${job.error ?? 'не удалось создать изображение'}`, mediaUrl: null });
          triggerAutoTitle(prompt);
        } else {
          await new Promise((r) => setTimeout(r, 2000));
          return poll();
        }
      };

      await poll();
    } catch (err: any) {
      patchOrAppendMessage(placeholder, { content: 'Ошибка генерации', mediaUrl: null });
      showToast(err.message ?? 'Ошибка генерации изображения', 'error');
      triggerAutoTitle(prompt);
    } finally {
      localStorage.removeItem(`pending_gen_${id}`);
      setGeneratingImage(false);
    }
  }, [accessToken, user, messagesReady, triggerAutoTitle]);

  // ── Генерация видео ────────────────────────────────────────────────────────────
  const handleGenerateVideo = useCallback(async (prompt: string, options?: VideoOptions) => {
    if (!accessToken || !messagesReady) return;
    if (generatingVideoRef.current) return;
    generatingVideoRef.current = true;
    genCancelledRef.current = false;
    setGeneratingVideo(true);

    addMessage({
      id: `temp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: 'user',
      content: prompt,
      mode: 'reel',
      tokensCost: 0,
      cacheHit: false,
      mediaUrl: options?.imageUrl ?? null,
      createdAt: new Date().toISOString(),
    });

    const placeholder: Message = {
      id: `gen-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: 'assistant',
      content: '',
      mode: 'reel',
      tokensCost: 0,
      cacheHit: false,
      mediaUrl: '__loading__',
      createdAt: new Date().toISOString(),
    };
    addMessage(placeholder);

    try {
      const { jobId } = await api.generate.reel({
        prompt,
        chatId: id,
        model: options?.videoModel ?? DEFAULT_VIDEO_MODEL_ID,
        videoDuration: options?.duration,
        videoAspectRatio: options?.aspectRatio,
        videoEnableAudio: options?.enableAudio,
        videoResolution: options?.resolution,
        videoImageUrl: options?.imageUrl || undefined,
        negativePrompt: options?.negativePrompt || undefined,
        videoCameraPreset: options?.cameraPreset,
      });
      localStorage.setItem(`pending_gen_${id}`, JSON.stringify({ jobId, mode: 'reel', prompt }));

      const poll = async (): Promise<void> => {
        if (!mountedRef.current) return;
        if (genCancelledRef.current) {
          patchOrAppendMessage(placeholder, { content: 'Генерация остановлена', mediaUrl: null });
          return;
        }
        const job = await api.generate.status(jobId);
        if (!mountedRef.current) return;
        if (genCancelledRef.current) {
          patchOrAppendMessage(placeholder, { content: 'Генерация остановлена', mediaUrl: null });
          return;
        }
        if (job.status === 'done' && job.mediaUrl) {
          patchOrAppendMessage(placeholder, { content: prompt, mediaUrl: job.mediaUrl, tokensCost: 0, jobId, provider: job.modelId ?? undefined });
          triggerAutoTitle(prompt);
        } else if (job.status === 'failed') {
          patchOrAppendMessage(placeholder, { content: `Ошибка: ${job.error ?? 'не удалось создать видео'}`, mediaUrl: null });
          triggerAutoTitle(prompt);
        } else {
          await new Promise((r) => setTimeout(r, 3000));
          return poll();
        }
      };

      await poll();
    } catch (err: any) {
      patchOrAppendMessage(placeholder, { content: 'Ошибка генерации видео', mediaUrl: null });
      if (err.code === 'LIMIT_VIDEOS') {
        setLimitType('LIMIT_VIDEOS');
      } else if (err.code === 'LIMIT_VIDEOS_UNAVAILABLE' || err.code === 'LIMIT_VIDEOS_FREE_PLAN' || err.code === 'FREE_LOCKED') {
        setLimitType(user?.plan === 'FREE' ? 'FREE_LOCKED' : 'LIMIT_VIDEOS_UNAVAILABLE');
      } else if (err.code === 'PLAN_RESTRICTED') {
        setUpgradeInfo(null);
        setLimitType(user?.plan === 'FREE' ? 'FREE_LOCKED' : 'MODEL_LOCKED');
      } else {
        showToast(err.message ?? 'Ошибка генерации видео', 'error');
      }
      triggerAutoTitle(prompt);
    } finally {
      localStorage.removeItem(`pending_gen_${id}`);
      generatingVideoRef.current = false;
      setGeneratingVideo(false);
    }
  }, [accessToken, messagesReady, triggerAutoTitle]);

  // ── Генерация музыки ───────────────────────────────────────────────────────────
  const handleGenerateMusic = useCallback(async (prompt: string, musicMode: MusicMode = 'short', musicDuration?: number, sunoStyle?: string, sunoTitle?: string, sunoInstrumental?: boolean, lyrics?: string) => {
    if (!accessToken || !messagesReady) return;
    if (generatingMusicRef.current) return;
    generatingMusicRef.current = true;
    genCancelledRef.current = false;
    setGeneratingMusic(true);

    addMessage({
      id: `temp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: 'user',
      content: prompt,
      mode: 'sound',
      tokensCost: 0,
      cacheHit: false,
      mediaUrl: null,
      createdAt: new Date().toISOString(),
    });

    const placeholder: Message = {
      id: `gen-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: 'assistant',
      content: '',
      mode: 'sound',
      tokensCost: 0,
      cacheHit: false,
      mediaUrl: '__loading__',
      createdAt: new Date().toISOString(),
    };
    addMessage(placeholder);

    try {
      const { jobId } = await api.generate.sound({ prompt, chatId: id, musicMode, musicDuration, lyrics, sunoStyle, sunoTitle, sunoInstrumental });
      localStorage.setItem(`pending_gen_${id}`, JSON.stringify({ jobId, mode: 'sound', prompt }));

      const poll = async (): Promise<void> => {
        if (!mountedRef.current) return;
        if (genCancelledRef.current) {
          patchOrAppendMessage(placeholder, { content: 'Генерация остановлена', mediaUrl: null });
          return;
        }
        const job = await api.generate.status(jobId);
        if (!mountedRef.current) return;
        if (genCancelledRef.current) {
          patchOrAppendMessage(placeholder, { content: 'Генерация остановлена', mediaUrl: null });
          return;
        }
        if (job.status === 'done' && job.mediaUrl) {
          patchOrAppendMessage(placeholder, { content: prompt, mediaUrl: job.mediaUrl, tokensCost: 0 });
          triggerAutoTitle(prompt);
        } else if (job.status === 'failed') {
          patchOrAppendMessage(placeholder, { content: `Ошибка: ${job.error ?? 'не удалось создать трек'}`, mediaUrl: null });
          triggerAutoTitle(prompt);
        } else {
          await new Promise((r) => setTimeout(r, 3000));
          return poll();
        }
      };

      await poll();
    } catch (err: any) {
      patchOrAppendMessage(placeholder, { content: 'Ошибка генерации музыки', mediaUrl: null });
      if (err.code === 'LIMIT_MUSIC') {
        setLimitType('LIMIT_MUSIC');
      } else if (err.code === 'LIMIT_MUSIC_UNAVAILABLE') {
        setLimitType('LIMIT_MUSIC_UNAVAILABLE');
      } else if (err.code === 'PLAN_RESTRICTED' || err.code === 'FREE_LOCKED') {
        setLimitType('FREE_LOCKED');
      } else {
        showToast(err.message ?? 'Ошибка генерации музыки', 'error');
      }
      triggerAutoTitle(prompt);
    } finally {
      localStorage.removeItem(`pending_gen_${id}`);
      generatingMusicRef.current = false;
      setGeneratingMusic(false);
    }
  }, [accessToken, messagesReady, triggerAutoTitle]);

  // ── Диспетчер — определение намерения по вводу пользователя с задержкой ────────
  const handleInputChange = useCallback((text: string) => {
    // Автоопределение только в режиме чата; пропускаем, если пользователь уже открыл виджет
    if (chatMode !== 'chat') return;
    if (dispatchTimerRef.current) clearTimeout(dispatchTimerRef.current);
    if (text.trim().length < 4) { setDispatchResult(null); return; }
    dispatchTimerRef.current = setTimeout(async () => {
      try {
        // Передаём последние 3 сообщения как контекст, чтобы диспетчер понимал "давай", "сделай это" и т.п.
        const recentContext = useChatStore.getState().messages
          .slice(-3)
          .map((m) => ({ role: m.role as 'user' | 'assistant', content: String(m.content).slice(0, 400) }));
        const result = await api.dispatch(text.trim(), recentContext.length > 0 ? recentContext : undefined);
        if (result.category !== 'chat') setDispatchResult(result);
        else setDispatchResult(null);
      } catch {
        // молча игнорируем — диспетчер работает по принципу best-effort
      }
    }, 800);
  }, [chatMode]);

  // Сбрасываем результат диспетчера при явном переключении режима пользователем
  const handleSetChatMode = useCallback((m: ChatMode) => {
    setChatMode(m);
    setDispatchResult(null);
    if (dispatchTimerRef.current) clearTimeout(dispatchTimerRef.current);
  }, []);

  // "Использовать промт" — заполняет InputBar промтом.
  // Переключает на нужный режим, чтобы появились виджеты (модель, длительность и т.п.)
  // и пользователь мог настроить параметры перед отправкой.
  const handleUsePrompt = useCallback((prompt: string, messageMode?: string) => {
    // Переключаем вкладку только когда домен ИЗВЕСТЕН по факту (сообщение реально
    // сгенерировано в этом режиме) — не угадываем по тексту, если AI просто
    // написал промт в обычном чате. В этом случае просто подставляем текст,
    // пользователь сам выберет вкладку.
    if (messageMode === 'reel') {
      handleSetChatMode('video');
    } else if (messageMode === 'sound') {
      handleSetChatMode('music');
    } else if (messageMode === 'vision') {
      handleSetChatMode('images');
    }
    setFillPrompt(prompt);
  }, [handleSetChatMode]);

  // ── Главный обработчик отправки ─────────────────────────────────────────────────
  const handleSend = useCallback(async (prompt: string, file?: File, videoOptions?: VideoOptions, musicMode?: MusicMode, musicDuration?: number, sunoStyle?: string, sunoTitle?: string, sunoInstrumental?: boolean, lyrics?: string, imageModel?: string, imageAspectRatio?: string) => {
    if ((isStreaming || generatingImage || generatingVideo || generatingMusic) || !accessToken || !messagesReady) return;
    // Сбрасываем предложение диспетчера при каждой отправке
    setDispatchResult(null);

    // ── Маршрутизация по режиму ────────────────────────────────────────────────
    // В режимах картинок/видео/музыки пользователь ВСЕГДА хочет генерацию — никогда не уходим в обычный AI-чат.
    // isPromptComposeRequest актуален только в режиме чата (где пользователь просит AI *написать* промт).
    if (chatMode === 'images' && !file) {
      if (prompt && isImageEditRequest(prompt) && lastGeneratedImageRef.current) {
        return handleGenerateImage(prompt, lastGeneratedImageRef.current, imageModel, imageAspectRatio);
      }
      return handleGenerateImage(prompt || 'beautiful landscape', undefined, imageModel, imageAspectRatio);
    }
    if (chatMode === 'images' && file && getFileCategory(file) === 'image') {
      // Прикреплённое в режиме "Картинки" фото — источник для правки по фото
      // (img2img), а не вложение для vision-чата. Раньше эта ветка вообще не
      // обрабатывалась: условие выше требовало !file, поэтому запрос с
      // прикреплённым фото проваливался в общую логику чата ниже и уходил в
      // vision-чат на ВЫБРАННОЙ ЧАТ-модели (а не imageModel) — если та не
      // умела распознавать картинки (например Sonar), пользователь получал
      // ошибку про чат-модель, хотя выбирал модель картинки (Nano Banana и т.п.).
      try {
        const { url } = await api.upload.image(file);
        return handleGenerateImage(prompt || 'отредактируй изображение', url, imageModel, imageAspectRatio);
      } catch {
        showToast('Не удалось загрузить изображение', 'error');
        return;
      }
    }
    if (chatMode === 'video') {
      const hasSourceImage = !!(file && getFileCategory(file) === 'image');
      if (!prompt.trim() && !hasSourceImage) return;

      // Image-to-video: прикреплённая картинка загружается на сервер,
      // её публичный URL уходит провайдеру как источник видео
      let effectiveVideoOptions = videoOptions;
      if (hasSourceImage) {
        try {
          const { url } = await api.upload.image(file!);
          const base: VideoOptions = videoOptions ?? {
            videoModel: DEFAULT_VIDEO_MODEL_ID, duration: '8s', aspectRatio: '16:9',
            enableAudio: false, resolution: '720p', negativePrompt: '',
          };
          effectiveVideoOptions = { ...base, imageUrl: url };
        } catch {
          showToast('Не удалось загрузить изображение', 'error');
          return;
        }
      }

      const lower = prompt.toLowerCase();
      const isRef = REF_KEYWORDS.some(kw => lower.includes(kw));
      if (isRef) {
        // "сделай по промту", "используй это" → извлекаем из последнего сообщения AI
        const lastAssistant = [...messages].reverse().find(m => m.role === 'assistant' && !m.mediaUrl);
        if (lastAssistant) {
          const extracted = extractImagePrompt(lastAssistant.content);
          if (extracted && extracted.length > 20) return handleGenerateVideo(extracted, effectiveVideoOptions);
        }
        showToast('Вставьте промт в поле ввода и нажмите отправить', 'warning');
        return;
      }
      return handleGenerateVideo(prompt.trim() || 'animate this image', effectiveVideoOptions);
    }
    if (chatMode === 'music') {
      if (!prompt.trim()) return;
      const lower = prompt.toLowerCase();
      const isRef = REF_KEYWORDS.some(kw => lower.includes(kw));
      if (isRef) {
        // "сделай по промту" → извлекаем из последнего сообщения AI
        const lastAssistant = [...messages].reverse().find(m => m.role === 'assistant' && !m.mediaUrl);
        if (lastAssistant) {
          const extracted = extractImagePrompt(lastAssistant.content);
          if (extracted && extracted.length > 20) return handleGenerateMusic(extracted, musicMode ?? 'short', musicDuration, sunoStyle, sunoTitle, sunoInstrumental, lyrics);
        }
        showToast('Вставьте промт в поле ввода и нажмите отправить', 'warning');
        return;
      }
      return handleGenerateMusic(prompt, musicMode ?? 'short', musicDuration, sunoStyle, sunoTitle, sunoInstrumental, lyrics);
    }

    // Режим чата — отправленное сообщение всегда идёт в чат, без угадывания
    // по тексту "а вдруг это про картинку". Хочет картинку — переключит вкладку
    // сам, она прямо в тулбаре.

    let imageUrl: string | undefined;
    let fileContent: string | undefined;
    let fileName: string | undefined;
    let fileLang: string | undefined;
    let fileDisplayUrl: string | null = null;

    if (file) {
      const category = getFileCategory(file);
      fileName = file.name;

      if (category === 'image') {
        if (model !== 'auto' && chatVisionModels.size > 0 && !chatVisionModels.has(model)) {
          showToast('Выбранная модель не распознаёт изображения — переключитесь на «Авто» или модель с поддержкой картинок', 'error');
          return;
        }
        try {
          // Картинка, прикреплённая в чате, всегда идёт в vision-чат (спросить/обсудить),
          // а не в платную генерацию правки — для правки есть вкладка "Картинка".
          imageUrl = await resizeImageToBase64(file);
          fileDisplayUrl = imageUrl;
        } catch {
          showToast('Не удалось обработать изображение', 'error');
        }
      } else if (category === 'text') {
        try {
          const raw = await readFileAsText(file);
          fileContent = raw.slice(0, 60_000);
          fileLang = file.name.split('.').pop()?.toLowerCase();
        } catch {
          showToast('Не удалось прочитать файл', 'error');
        }
      } else {
        try {
          showToast('Извлечение текста из файла...', 'info');
          const result = await api.upload.extract(file);
          fileContent = result.text;
          fileLang = result.lang;
          if (result.truncated) showToast('Файл обрезан до 60 000 символов', 'warning');
        } catch (err: any) {
          showToast(err.message ?? 'Ошибка загрузки файла', 'error');
          return;
        }
      }
    }

    const displayContent = prompt || (fileName ? `[Файл: ${fileName}]` : '');
    const tempUserMsg = {
      id: `temp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: 'user' as const,
      content: displayContent,
      mode: 'chat',
      tokensCost: 0,
      cacheHit: false,
      mediaUrl: fileDisplayUrl,
      fileName: fileName ?? null,
      createdAt: new Date().toISOString(),
    };
    addMessage(tempUserMsg);
    setStreaming(true);

    try {
      const { sendMessage: send } = await import('@/lib/socket');

      const history = messages
        .filter((m) => m.id !== tempUserMsg.id)
        .slice(-10)
        .map((m) => ({ role: m.role, content: m.content }));

      const { tokensCost, cacheHit, model: usedModel } = await send({
        chatId: id,
        model,
        prompt,
        history,
        jwt: (await ensureFreshAccessToken()) ?? accessToken,
        imageUrl,
        fileContent,
        fileName,
        fileLang,
      });

      const { streamContent } = useChatStore.getState();
      const assistantMsg = {
        id: `msg-${Date.now()}`,
        role: 'assistant' as const,
        content: streamContent,
        mode: 'chat',
        provider: usedModel,
        tokensCost,
        cacheHit,
        mediaUrl: null,
        createdAt: new Date().toISOString(),
      };
      commitStream(assistantMsg);
      // Обновляем баланс Caspers после каждого ответа AI (токены были списаны)
      useAuthStore.getState().refreshUser();
      // Заголовок приходит отдельным WS-событием 'title' → обрабатывается глобально в socket.ts

    } catch (err: any) {
      useChatStore.getState().clearStream();
      if (err.code === 'LIMIT_MESSAGES') {
        setLimitType('LIMIT_MESSAGES');
      } else if (err.code === 'LIMIT_PRO_MESSAGES' || err.code === 'LIMIT_PRO_UNAVAILABLE') {
        setLimitType('LIMIT_PRO_MESSAGES');
      } else if (err.code === 'LIMIT_IMAGES') {
        setLimitType('LIMIT_IMAGES');
      } else if (err.code === 'LIMIT_FILES') {
        setLimitType('LIMIT_FILES');
      } else if (err.code === 'FREE_LOCKED') {
        setLimitType('FREE_LOCKED');
      } else if (err.code === 'PLAN_RESTRICTED') {
        setUpgradeInfo(null);
        setLimitType(user?.plan === 'FREE' ? 'FREE_LOCKED' : 'MODEL_LOCKED');
      } else if (err.code === 'TASK_IN_PROGRESS') {
        showToast('Подождите — предыдущий запрос ещё выполняется', 'warning');
      } else if (err.code === 'RATE_LIMITED') {
        showToast('Слишком быстро! Подождите минуту.', 'warning');
      } else if (err.code === 'STREAM_TIMEOUT') {
        const saved = await recoverSavedAnswer(id, prompt);
        if (saved) {
          addMessage(saved);
          useAuthStore.getState().refreshUser();
        } else {
          addFailureMessage('Сбой соединения. Попробуйте ещё раз чуть позже.');
        }
      } else {
        // Незнакомый/новый код ошибки — не оставляем пользователя без обратной связи
        addFailureMessage(err.message ?? 'Сбой. Попробуйте ещё раз чуть позже.');
      }
    }
  }, [id, messages, model, accessToken, isStreaming, generatingImage, generatingVideo, generatingMusic, chatMode, user, messagesReady, handleGenerateImage, handleGenerateVideo, handleGenerateMusic, showToast]);

  const busy = isStreaming || generatingImage || generatingVideo || generatingMusic || !messagesReady;

  // isLoading = true, пока ждём токен ИЛИ ждём сообщения с сервера
  const isLoading = !accessToken || !messagesReady;

  const placeholder = chatMode === 'images'
    ? 'Опишите изображение...'
    : chatMode === 'video'
      ? 'Опишите видео...'
      : chatMode === 'music'
        ? 'Опишите стиль или настроение музыки...'
        : 'Продолжайте диалог...';

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <LimitPopup type={limitType} onClose={() => setLimitType(null)} upgrade={upgradeInfo} userPlan={user?.plan} />

      <ChatWindow onSuggestion={handleSend} onUsePrompt={handleUsePrompt} isLoading={isLoading} />

      <InputBar
        onSend={handleSend}
        onStop={() => {
          // Раньше здесь трогался только чатовый стрим (abortStream/setStreaming) —
          // во время генерации картинки/видео/музыки кнопка была видна (isStreaming={busy}
          // покрывает все режимы), но клик не делал вообще ничего: у poll-циклов
          // не было способа прерваться. Теперь гасим то, что реально активно —
          // мгновенно, не дожидаясь следующего тика poll() (см. genCancelledRef).
          abortStream();
          setStreaming(false);
          genCancelledRef.current = true;
          setGeneratingImage(false);
          setGeneratingVideo(false);
          setGeneratingMusic(false);
          generatingVideoRef.current = false;
          generatingMusicRef.current = false;
        }}
        isStreaming={busy}
        disabled={busy}
        placeholder={placeholder}
        presetImageModel={presetImageModel}
        presetVideoModel={presetVideoModel}
        model={model}
        setModel={setModel}
        userPlan={user?.plan}
        onUpgradeRequired={(info) => {
          setUpgradeInfo(info ?? null);
          // Бесплатный тариф — только чат: общий текст; на платном показываем, какая именно модель закрыта.
          setLimitType(user?.plan === 'FREE' || !info ? 'FREE_LOCKED' : 'MODEL_LOCKED');
        }}
        chatMode={chatMode}
        setChatMode={handleSetChatMode}
        dispatchResult={dispatchResult}
        onInputChange={handleInputChange}
        fillPrompt={fillPrompt}
        userImages={user?.images_this_week}
        userMusic={user?.music_this_week}
        userVideos={user?.videos_this_month}
      />
    </div>
  );
}
