const fs = require('fs');
const path = require('path');
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const geminiService = require('./geminiService');
const storeState = require('../config/storeState');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const botSentMessageIds = new Set();
const pendingBotReplies = [];
const chatQueues = new Map();

const IGNORED_MSG_TYPES = new Set([
  'e2e_notification',
  'notification',
  'notification_template',
  'protocol',
  'gp2',
  'call_log',
  'revoked',
  'reaction'
]);

const getBrowserExecutablePath = () => {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ];

  return candidates.find((p) => p && fs.existsSync(p));
};

const formatNomorIndo = (raw) => {
  const digits = String(raw || '').replace(/[^0-9]/g, '');
  if (!digits) return null;
  if (digits.startsWith('62')) return '0' + digits.slice(2);
  return digits;
};

const cleanupPendingReplies = () => {
  const now = Date.now();
  for (let i = pendingBotReplies.length - 1; i >= 0; i--) {
    if (pendingBotReplies[i].expiresAt <= now) {
      pendingBotReplies.splice(i, 1);
    }
  }
};

const isBotOwnMessage = (msg, body) => {
  const shortId = msg.id?.id || '';
  const serializedId = msg.id?._serialized || '';

  if ((shortId && botSentMessageIds.has(shortId)) || (serializedId && botSentMessageIds.has(serializedId))) {
    return true;
  }

  cleanupPendingReplies();
  const matched = pendingBotReplies.some((item) => item.text === body);
  if (matched) {
    if (shortId) {
      botSentMessageIds.add(shortId);
      setTimeout(() => botSentMessageIds.delete(shortId), 3 * 60 * 1000);
    }
    if (serializedId) {
      botSentMessageIds.add(serializedId);
      setTimeout(() => botSentMessageIds.delete(serializedId), 3 * 60 * 1000);
    }
    return true;
  }

  return false;
};

const resolveSessionKeys = async (msg) => {
  const keys = new Set();
  const primaryChatId = msg.id?.remote || (msg.fromMe ? msg.to : msg.from);

  if (primaryChatId) keys.add(primaryChatId);
  if (msg.from && !msg.fromMe) keys.add(msg.from);
  if (msg.to && msg.fromMe) keys.add(msg.to);

  let nomorPelanggan = primaryChatId ? formatNomorIndo(primaryChatId.split('@')[0]) : null;

  try {
    const chat = await msg.getChat();
    if (chat?.id?._serialized) {
      keys.add(chat.id._serialized);
    }

    const contact = msg.fromMe && chat?.getContact
      ? await chat.getContact()
      : await msg.getContact();

    if (contact?.number) {
      nomorPelanggan = formatNomorIndo(contact.number);
    }
    if (contact?.id?._serialized) {
      keys.add(contact.id._serialized);
    }
  } catch (_) {
    // Fallback jika metadata chat/kontak gagal diambil
  }

  if (nomorPelanggan) {
    keys.add(`phone:${nomorPelanggan}`);
  }

  return {
    primaryChatId,
    sessionKeys: Array.from(keys),
    nomorPelanggan
  };
};

const isAnyKeyPaused = (sessionKeys) => {
  if (storeState.isGlobalBotPaused()) return true;
  return sessionKeys.some((key) => storeState.isBotPausedForSession(key));
};

const sendBotReply = async (client, chatId, text, { keepUnread = true } = {}) => {
  const cleanText = String(text || '').trim();
  if (!cleanText) return;

  pendingBotReplies.push({
    chatId,
    text: cleanText,
    expiresAt: Date.now() + 30 * 1000
  });

  let chat = null;
  try {
    chat = await client.getChatById(chatId);
    await chat.sendStateTyping();
    await sleep(1200 + Math.floor(Math.random() * 1000));
    await chat.clearState();
  } catch (_) {
    // Abaikan jika typing state gagal
  }

  const sentMsg = await client.sendMessage(chatId, cleanText);
  const shortId = sentMsg?.id?.id;
  const serializedId = sentMsg?.id?._serialized;

  if (shortId) {
    botSentMessageIds.add(shortId);
    setTimeout(() => botSentMessageIds.delete(shortId), 3 * 60 * 1000);
  }
  if (serializedId) {
    botSentMessageIds.add(serializedId);
    setTimeout(() => botSentMessageIds.delete(serializedId), 3 * 60 * 1000);
  }

  if (keepUnread) {
    try {
      await sleep(400);
      const targetChat = chat || (await client.getChatById(chatId));
      await targetChat.markUnread();
    } catch (_) {
      // Abaikan jika gagal menandai unread
    }
  }
};

const initWhatsApp = () => {
  let botStartTime = Math.floor(Date.now() / 1000);
  const executablePath = getBrowserExecutablePath();

  if (executablePath) {
    console.log(`[WhatsApp] Menggunakan browser lokal: ${executablePath}`);
  } else {
    console.warn('[WhatsApp] Chrome/Edge tidak ditemukan di path default Windows.');
  }

  const client = new Client({
    authStrategy: new LocalAuth({ clientId: 'bakerybot-admin' }),
    puppeteer: {
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu'
      ]
    }
  });

  client.on('qr', (qr) => {
    console.log('\n[WhatsApp] Scan QR Code ini dari WA di HP kamu (Perangkat Tertaut):');
    qrcode.generate(qr, { small: true });
  });

  client.on('loading_screen', (percent, message) => {
    console.log(`[WhatsApp] Loading ${percent}% - ${message}`);
  });

  client.on('authenticated', () => {
    console.log('[WhatsApp] Autentikasi berhasil, menyinkronkan chat...');
  });

  client.on('ready', () => {
    botStartTime = Math.floor(Date.now() / 1000);
    console.log('[WhatsApp] Bot WA terhubung & siap melayani!');
    console.log('[WhatsApp] Command Admin: "/stop" & "/bot" (per chat) | "/stopall" & "/botall" (semua chat)');
  });

  client.on('auth_failure', (msg) => {
    console.error('[WhatsApp] Autentikasi gagal:', msg);
  });

  client.on('disconnected', (reason) => {
    console.warn('[WhatsApp] Koneksi terputus:', reason);
  });

  client.on('message_create', async (msg) => {
    try {
      if (msg.timestamp && msg.timestamp < botStartTime - 15) {
        return;
      }

      if (IGNORED_MSG_TYPES.has(msg.type)) {
        return;
      }

      const rawChatId = msg.id?.remote || (msg.fromMe ? msg.to : msg.from);
      if (!rawChatId) return;

      if (
        rawChatId.endsWith('@g.us') ||
        rawChatId === 'status@broadcast' ||
        rawChatId.endsWith('@newsletter')
      ) {
        return;
      }

      const body = String(msg.body || '').trim();
      if (!body) return;

      // ========================================================
      // 1. JIKA PESAN KELUAR (fromMe)
      // ========================================================
      if (msg.fromMe) {
        if (isBotOwnMessage(msg, body)) {
          return;
        }

        const { primaryChatId, sessionKeys, nomorPelanggan } = await resolveSessionKeys(msg);
        const command = body.toLowerCase();

        // Command Global (bisa diketik dari chat pelanggan maupun Message Yourself)
        if (command === '/stopall') {
          storeState.setGlobalBotPaused(true);
          console.log('[WA Takeover] GLOBAL STOP (/stopall): Bot berhenti membalas SEMUA pesan.');
          await sendBotReply(
            client,
            primaryChatId,
            '🛑 _BakeryBot DINONAKTIFKAN untuk semua chat. Ketik /botall untuk mengaktifkan kembali._',
            { keepUnread: false }
          );
          return;
        }

        if (command === '/botall') {
          storeState.setGlobalBotPaused(false);
          console.log('[WA Takeover] GLOBAL START (/botall): Bot aktif kembali untuk SEMUA pesan.');
          await sendBotReply(
            client,
            primaryChatId,
            '✅ _BakeryBot DIAKTIFKAN kembali untuk semua chat._',
            { keepUnread: false }
          );
          return;
        }

        // Fitur tes mandiri lewat "Message Yourself" pakai awalan /test
        if (msg.from === msg.to) {
          if (command.startsWith('/test ')) {
            const testMsg = body.slice(6).trim();
            const result = await geminiService.generateChatReply(testMsg, {
              sessionId: 'wa-self-test',
              defaultKontak: nomorPelanggan
            });
            if (result?.reply) {
              await sendBotReply(client, primaryChatId, result.reply, { keepUnread: false });
            }
          }
          return;
        }

        // Command Per-Chat
        if (command === '/bot') {
          sessionKeys.forEach((key) => storeState.releaseAdminTakeover(key));
          console.log(`[WA Takeover] Bot diaktifkan kembali untuk ${sessionKeys.join(', ')}`);
          await sendBotReply(
            client,
            primaryChatId,
            '🤖 _BakeryBot kembali aktif menangani percakapan ini._',
            { keepUnread: false }
          );
          return;
        }

        if (command === '/stop') {
          sessionKeys.forEach((key) => storeState.markAdminTakeover(key, { forceManual: true }));
          console.log(`[WA Takeover] Bot dinonaktifkan manual (/stop) untuk ${sessionKeys.join(', ')}`);
          await sendBotReply(
            client,
            primaryChatId,
            '⏸️ _BakeryBot dijeda untuk chat ini. Ketik /bot untuk mengaktifkan lagi._',
            { keepUnread: false }
          );
          return;
        }

        // Ketikan manual murni dari HP / WA Web Admin
        sessionKeys.forEach((key) => storeState.markAdminTakeover(key));
        console.log(
          `[WA Takeover] Admin membalas manual ke ${sessionKeys.join(', ')} (teks="${body.slice(0, 25)}") -> Bot pause otomatis.`
        );
        return;
      }

      // ========================================================
      // 2. JIKA PESAN MASUK DARI PELANGGAN (!msg.fromMe)
      // ========================================================
      const { primaryChatId, sessionKeys, nomorPelanggan } = await resolveSessionKeys(msg);

      if (isAnyKeyPaused(sessionKeys)) {
        const alasan = storeState.isGlobalBotPaused() ? 'global /stopall aktif' : 'sedang di-takeover Admin';
        console.log(`[WA Skip] Pesan dari ${nomorPelanggan || primaryChatId} dilewati (${alasan}).`);
        return;
      }

      const prevTask = chatQueues.get(primaryChatId) || Promise.resolve();
      const nextTask = prevTask.then(async () => {
        try {
          if (isAnyKeyPaused(sessionKeys)) return;

          console.log(`[WA Masuk] ${nomorPelanggan}: ${body}`);

          const result = await geminiService.generateChatReply(body, {
            sessionId: nomorPelanggan ? `wa-${nomorPelanggan}` : primaryChatId,
            defaultKontak: nomorPelanggan
          });

          if (result?.reply && !isAnyKeyPaused(sessionKeys)) {
            await sendBotReply(client, primaryChatId, result.reply);
          }
        } catch (err) {
          console.error(`[WA Error] Gagal memproses pesan ${primaryChatId}:`, err.message);
        }
      });

      chatQueues.set(primaryChatId, nextTask);
    } catch (error) {
      console.error('[WA Listener Error]:', error.message);
    }
  });

  client.initialize();
  return client;
};

module.exports = {
  initWhatsApp
};