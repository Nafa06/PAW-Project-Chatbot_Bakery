const geminiService = require('../services/geminiService');
const storeState = require('../config/storeState');

const handleChat = async (req, res) => {
  try {
    const rawMessage = req.cleanMessage ?? req.body?.message;
    if (typeof rawMessage !== 'string' || !rawMessage.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Pesan tidak boleh kosong!'
      });
    }

    const message = rawMessage.trim();
    const rawSessionId = req.body?.sessionId;
    const sessionId = typeof rawSessionId === 'string' && rawSessionId.trim()
      ? rawSessionId.trim().slice(0, 64)
      : 'web-default';

    if (storeState.isBotPausedForSession(sessionId)) {
      return res.status(200).json({
        success: true,
        data: {
          pausedByTakeover: true,
          reply: 'Percakapan sedang ditangani langsung oleh Admin.',
          orderCreated: false
        }
      });
    }

    const result = await geminiService.generateChatReply(message, { sessionId });

    return res.status(200).json({
      success: true,
      data: {
        pausedByTakeover: false,
        reply: result.reply,
        orderCreated: Boolean(result.orderCreated)
      }
    });
  } catch (error) {
    const rawMsg = String(error?.message || '');
    console.error('[ChatController Error]:', error?.code || error?.status || '', rawMsg);

    if (
      error?.code === 'MISSING_API_KEY' ||
      /API[_ ]?KEY|API_KEY_INVALID|not set/i.test(rawMsg)
    ) {
      return res.status(503).json({
        success: false,
        message: 'Layanan asisten AI belum dikonfigurasi oleh admin (API key tidak tersedia). Silakan hubungi admin toko secara langsung.'
      });
    }

    if (
      error?.code === 'QUOTA_EXCEEDED' ||
      error?.status === 429 ||
      /429|RESOURCE_EXHAUSTED|quota/i.test(rawMsg)
    ) {
      return res.status(429).json({
        success: false,
        message: 'Kuota layanan asisten AI sedang penuh (batas pemakaian API tercapai). Silakan coba lagi beberapa saat nanti atau hubungi admin toko.'
      });
    }

    return res.status(500).json({
      success: false,
      message: 'Terjadi gangguan pada layanan asisten AI. Silakan coba lagi.'
    });
  }
};

const resetChat = (req, res) => {
  const rawSessionId = req.body?.sessionId;
  const sessionId = typeof rawSessionId === 'string' && rawSessionId.trim()
    ? rawSessionId.trim().slice(0, 64)
    : 'web-default';

  geminiService.resetChatSession(sessionId);
  storeState.releaseAdminTakeover(sessionId);

  return res.status(200).json({
    success: true,
    message: 'Sesi percakapan berhasil direset.'
  });
};

const getStoreState = async (req, res) => {
  try {
    await geminiService.cekKapasitasDanBentrok(null);
    return res.status(200).json({
      success: true,
      data: storeState.getState()
    });
  } catch (error) {
    console.error('[StoreState Error]:', error.message);
    return res.status(200).json({
      success: true,
      data: storeState.getState()
    });
  }
};

const updateStoreState = async (req, res) => {
  try {
    const payload = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    storeState.setAdminToggle(payload);
    await geminiService.cekKapasitasDanBentrok(null);

    return res.status(200).json({
      success: true,
      data: storeState.getState()
    });
  } catch (error) {
    console.error('[UpdateStoreState Error]:', error.message);
    return res.status(200).json({
      success: true,
      data: storeState.getState()
    });
  }
};

module.exports = {
  handleChat,
  resetChat,
  getStoreState,
  updateStoreState
};