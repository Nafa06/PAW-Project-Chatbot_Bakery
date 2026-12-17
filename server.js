const app = require('./app');
const config = require('./config');
const { initWhatsApp } = require('./services/whatsappService');
const { initTelegram, stopTelegram } = require('./services/telegramService');

const server = app.listen(config.port, () => {
  console.log(`Server jalan di http://localhost:${config.port}`);
  initWhatsApp();
  initTelegram();
});

const shutdown = () => {
  stopTelegram();
  server.close(() => process.exit(0));
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);