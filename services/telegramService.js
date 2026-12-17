const pesananService = require('./pesananService');

const TELEGRAM_API_BASE = 'https://api.telegram.org';
const POLL_TIMEOUT_SEC = 25;
const REQUEST_TIMEOUT_MS = 8000;

let isPolling = false;
let shouldRun = false;
let pollingAbortController = null;
let lastUpdateId = 0;
let botStartTime = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const getConfig = () => ({
  token: String(process.env.TELEGRAM_BOT_TOKEN || '').trim(),
  adminChatId: String(process.env.TELEGRAM_CHAT_ID || '').trim()
});

const escapeHtml = (value) => {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
};

const formatRupiah = (value) => {
  return `Rp ${Number(value || 0).toLocaleString('id-ID')}`;
};

const isAdminChat = (chatId) => {
  const { adminChatId } = getConfig();
  if (!adminChatId) return false;
  return String(chatId).trim() === adminChatId;
};

const callTelegramApi = async (method, payload = {}, options = {}) => {
  const { token } = getConfig();
  if (!token) {
    throw new Error('TELEGRAM_BOT_TOKEN belum dikonfigurasi di .env');
  }

  const timeoutMs = options.timeoutMs || REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const externalSignal = options.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetch(`${TELEGRAM_API_BASE}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      const err = new Error(data.description || `Telegram API HTTP ${res.status}`);
      err.status = data.error_code || res.status;
      throw err;
    }

    return data.result;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
};

const sendMessage = async (chatId, htmlText) => {
  const { token } = getConfig();
  if (!token || !chatId) {
    return { ok: false, skipped: true };
  }

  try {
    await callTelegramApi('sendMessage', {
      chat_id: chatId,
      text: htmlText,
      parse_mode: 'HTML',
      disable_web_page_preview: true
    });
    return { ok: true };
  } catch (error) {
    console.error('[Telegram Send Error]:', error.message);
    return { ok: false, error: error.message };
  }
};

const notifyNewOrder = async (order, sumber = 'Web') => {
  const { token, adminChatId } = getConfig();
  if (!token || !adminChatId) {
    console.warn('[Telegram] Skip notifikasi: TELEGRAM_BOT_TOKEN atau TELEGRAM_CHAT_ID belum diatur.');
    return { ok: false, skipped: true };
  }

  const pesan = [
    '<b>PESANAN BARU - BAKERYBOT</b>',
    '',
    `<b>ID Pesanan:</b> #${escapeHtml(order?.id ?? '-')}`,
    `<b>Sumber:</b> ${escapeHtml(sumber)}`,
    `<b>Pelanggan:</b> ${escapeHtml(order?.pelanggan ?? '-')}`,
    `<b>Kontak:</b> ${escapeHtml(order?.kontak ?? '-')}`,
    `<b>Rincian:</b> ${escapeHtml(order?.rincian ?? '-')}`,
    `<b>Deadline:</b> ${escapeHtml(order?.deadline ?? '-')}`,
    `<b>Estimasi Total:</b> ${formatRupiah(order?.estimasi)}`,
    `<b>Status:</b> ${escapeHtml(order?.status || 'Menunggu DP')}`
  ].join('\n');

  return sendMessage(adminChatId, pesan);
};

const handleStartCommand = (chatId, admin) => {
  if (!admin) {
    return sendMessage(
      chatId,
      [
        '<b>Halo! Ini BakeryBot Assistant.</b>',
        '',
        'Perintah yang tersedia:',
        '• <code>/menu</code> — Lihat katalog kue &amp; biaya tambahan',
        '',
        `<i>Chat ID kamu:</i> <code>${escapeHtml(chatId)}</code>`,
        '<i>Perintah manajemen pesanan hanya dapat diakses oleh Admin.</i>'
      ].join('\n')
    );
  }

  return sendMessage(
    chatId,
    [
      '<b>BakeryBot Admin Bot Aktif</b>',
      '',
      'Daftar perintah:',
      '• <code>/menu</code> — Lihat katalog kue &amp; biaya tambahan',
      '• <code>/status</code> — Ringkasan operasional &amp; kuota pesanan',
      '• <code>/pesanan</code> — Daftar 10 pesanan aktif terbaru',
      '• <code>/cek &lt;id&gt;</code> — Detail pesanan berdasarkan ID',
      '• <code>/update &lt;id&gt; &lt;status&gt;</code> — Ubah status pesanan',
      '  <i>(Menunggu DP | Proses Dapur | Selesai | Batal)</i>'
    ].join('\n')
  );
};

const handleMenuCommand = async (chatId) => {
  const { katalogDasar, biayaTambahan } = await pesananService.getKatalog();

  const lines = ['<b>KATALOG DASAR BAKERYBOT</b>'];
  if (!katalogDasar.length) {
    lines.push('Belum ada data katalog di database.');
  } else {
    katalogDasar.forEach((k, idx) => {
      lines.push(
        `${idx + 1}. <b>${escapeHtml(k.jenis)}</b> — ${formatRupiah(k.hargaDasar)} (${escapeHtml(k.waktuNormal)})`
      );
    });
  }

  if (biayaTambahan.length) {
    lines.push('', '<b>BIAYA TAMBAHAN</b>');
    biayaTambahan.forEach((b) => {
      lines.push(`• ${escapeHtml(b.parameter)}: ${escapeHtml(b.range)}`);
    });
  }

  return sendMessage(chatId, lines.join('\n'));
};

const handleStatusCommand = async (chatId) => {
  const info = await pesananService.getRingkasanToko();
  const modeToko = info.isFullOrder ? `FULL ORDER (${info.sumberFullOrder})` : 'OPEN (Buka)';
  const jamStatus = info.isAdminOffline ? 'Di luar jam operasional' : 'Dalam jam operasional';

  const lines = [
    '<b>STATUS TOKO BAKERYBOT</b>',
    '',
    `<b>Mode Order:</b> ${escapeHtml(modeToko)}`,
    `<b>Jam Operasional:</b> ${escapeHtml(info.jamOperasionalText)} (${escapeHtml(jamStatus)})`,
    `<b>Pesanan Aktif:</b> ${info.totalPesananAktif} / ${info.maxPesananPerMinggu}`,
    `• Menunggu DP: ${info.menungguDp}`,
    `• Proses Dapur: ${info.prosesDapur}`,
    `<b>Total Riwayat Pesanan:</b> ${info.totalSemuaPesanan}`
  ];

  if (info.estimasiBukaOrder) {
    lines.push(`<b>Estimasi Buka Lagi:</b> ${escapeHtml(info.estimasiBukaOrder)}`);
  }

  return sendMessage(chatId, lines.join('\n'));
};

const handlePesananCommand = async (chatId) => {
  const daftar = await pesananService.getPesananAktif(10);
  if (!daftar.length) {
    return sendMessage(chatId, 'Tidak ada pesanan aktif saat ini.');
  }

  const lines = ['<b>PESANAN AKTIF TERBARU (MAKS 10)</b>', ''];
  daftar.forEach((o) => {
    lines.push(
      `<b>#${escapeHtml(o.id)} — ${escapeHtml(o.status)}</b>\n` +
        `Pelanggan: ${escapeHtml(o.pelanggan)} (${escapeHtml(o.kontak)})\n` +
        `Rincian: ${escapeHtml(o.rincian)}\n` +
        `Deadline: ${escapeHtml(o.deadline)} | ${formatRupiah(o.estimasi)}`
    );
  });

  return sendMessage(chatId, lines.join('\n\n'));
};

const handleCekCommand = async (chatId, argText) => {
  const numericId = parseInt(String(argText || '').replace(/[^0-9]/g, ''), 10);
  if (!numericId) {
    return sendMessage(chatId, 'Format salah. Contoh: <code>/cek 1</code>');
  }

  const hasil = await pesananService.findPesanan({ id: numericId });
  if (!hasil.length) {
    return sendMessage(chatId, `Pesanan dengan ID <b>#${numericId}</b> tidak ditemukan.`);
  }

  const o = hasil[0];
  return sendMessage(
    chatId,
    [
      `<b>DETAIL PESANAN #${escapeHtml(o.id)}</b>`,
      '',
      `<b>Pelanggan:</b> ${escapeHtml(o.pelanggan)}`,
      `<b>Kontak:</b> ${escapeHtml(o.kontak)}`,
      `<b>Rincian:</b> ${escapeHtml(o.rincian)}`,
      `<b>Deadline:</b> ${escapeHtml(o.deadline)}`,
      `<b>Estimasi:</b> ${formatRupiah(o.estimasi)}`,
      `<b>Status:</b> ${escapeHtml(o.status)}`
    ].join('\n')
  );
};

const handleUpdateCommand = async (chatId, argText) => {
  const match = String(argText || '').trim().match(/^(\d+)\s+(.+)$/);
  if (!match) {
    return sendMessage(
      chatId,
      [
        'Format salah. Contoh: <code>/update 1 Proses Dapur</code>',
        `Status valid: ${escapeHtml(pesananService.STATUS_VALID.join(', '))}`
      ].join('\n')
    );
  }

  const id = parseInt(match[1], 10);
  const statusInput = match[2].trim();

  try {
    const updated = await pesananService.updateStatusPesanan(id, statusInput);
    if (!updated) {
      return sendMessage(chatId, `Pesanan dengan ID <b>#${id}</b> tidak ditemukan.`);
    }

    return sendMessage(
      chatId,
      [
        `<b>Status pesanan #${escapeHtml(updated.id)} berhasil diperbarui.</b>`,
        `Pelanggan: ${escapeHtml(updated.pelanggan)}`,
        `Status baru: <b>${escapeHtml(updated.status)}</b>`
      ].join('\n')
    );
  } catch (err) {
    if (err.code === 'INVALID_STATUS') {
      return sendMessage(chatId, escapeHtml(err.message));
    }
    throw err;
  }
};

const handleIncomingMessage = async (msg) => {
  const chatId = msg?.chat?.id;
  const text = String(msg?.text || '').trim();
  if (!chatId || !text) return;

  // Abaikan pesan lama yang terkirim sebelum server dinyalakan
  if (msg.date && msg.date < botStartTime - 5) return;

  if (!text.startsWith('/')) return;

  const firstSpace = text.indexOf(' ');
  const rawCommand = firstSpace === -1 ? text : text.slice(0, firstSpace);
  const args = firstSpace === -1 ? '' : text.slice(firstSpace + 1).trim();
  const command = rawCommand.split('@')[0].toLowerCase();
  const admin = isAdminChat(chatId);

  try {
    if (command === '/start' || command === '/help') {
      await handleStartCommand(chatId, admin);
      return;
    }

    if (command === '/menu') {
      await handleMenuCommand(chatId);
      return;
    }

    // Batas otorisasi khusus admin untuk perintah operasional/data pesanan
    if (['/status', '/pesanan', '/cek', '/update'].includes(command)) {
      if (!admin) {
        await sendMessage(
          chatId,
          'Akses ditolak. Perintah ini hanya dapat digunakan oleh Admin BakeryBot.'
        );
        return;
      }

      if (command === '/status') await handleStatusCommand(chatId);
      else if (command === '/pesanan') await handlePesananCommand(chatId);
      else if (command === '/cek') await handleCekCommand(chatId, args);
      else if (command === '/update') await handleUpdateCommand(chatId, args);
      return;
    }

    await sendMessage(chatId, 'Perintah tidak dikenali. Kirim /start untuk melihat daftar perintah.');
  } catch (error) {
    console.error(`[Telegram Command Error] (${command}):`, error.message);
    await sendMessage(chatId, 'Terjadi kesalahan saat memproses perintah. Silakan coba lagi.');
  }
};

const pollLoop = async () => {
  isPolling = true;
  console.log('[Telegram] Long polling aktif.');

  while (shouldRun) {
    pollingAbortController = new AbortController();

    try {
      const updates = await callTelegramApi(
        'getUpdates',
        {
          offset: lastUpdateId,
          timeout: POLL_TIMEOUT_SEC,
          allowed_updates: ['message']
        },
        {
          timeoutMs: (POLL_TIMEOUT_SEC + 10) * 1000,
          signal: pollingAbortController.signal
        }
      );

      for (const update of updates) {
        lastUpdateId = update.update_id + 1;
        if (update.message) {
          await handleIncomingMessage(update.message);
        }
      }
    } catch (error) {
      if (!shouldRun || error.name === 'AbortError') break;

      if (error.status === 409) {
        console.error(
          '[Telegram] Conflict 409: Ada proses polling lain yang memakai bot token yang sama. Polling dihentikan.'
        );
        shouldRun = false;
        break;
      }

      console.error('[Telegram Polling Error]:', error.message);
      await sleep(3000);
    }
  }

  isPolling = false;
  pollingAbortController = null;
  console.log('[Telegram] Long polling berhenti.');
};

const initTelegram = () => {
  const { token, adminChatId } = getConfig();
  if (!token) {
    console.warn('[Telegram] TELEGRAM_BOT_TOKEN belum diatur di .env. Bot Telegram tidak dijalankan.');
    return;
  }

  if (!adminChatId) {
    console.warn(
      '[Telegram] TELEGRAM_CHAT_ID belum diatur di .env. Notifikasi & command admin akan dinonaktifkan sementara.'
    );
  }

  if (isPolling) {
    console.warn('[Telegram] Long polling sudah berjalan, skip duplikasi.');
    return;
  }

  botStartTime = Math.floor(Date.now() / 1000);
  shouldRun = true;
  pollLoop();
};

const stopTelegram = () => {
  shouldRun = false;
  if (pollingAbortController) {
    pollingAbortController.abort();
  }
};

module.exports = {
  initTelegram,
  stopTelegram,
  sendMessage,
  notifyNewOrder
};