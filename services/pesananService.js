const ProdukModel = require('../models/produkModel');
const storeState = require('../config/storeState');

const STATUS_VALID = ['Menunggu DP', 'Proses Dapur', 'Selesai', 'Batal'];

const createPesanan = async (data) => {
  return ProdukModel.createPesanan(data);
};

const getKatalog = async () => {
  const { katalogDasar, biayaTambahan } = await ProdukModel.getAll();
  return { katalogDasar, biayaTambahan };
};

const getPesananAktif = async (limit = 10) => {
  const { rekapPesanan } = await ProdukModel.getAll();
  return rekapPesanan
    .filter((o) => {
      const st = String(o.status || '').trim().toLowerCase();
      return st !== 'selesai' && st !== 'batal';
    })
    .slice(0, limit);
};

const findPesanan = async (query) => {
  return ProdukModel.findPesanan(query);
};

const updateStatusPesanan = async (id, statusBaru) => {
  const normalized = STATUS_VALID.find(
    (s) => s.toLowerCase() === String(statusBaru || '').trim().toLowerCase()
  );

  if (!normalized) {
    const err = new Error(`Status tidak valid. Pilihan: ${STATUS_VALID.join(', ')}`);
    err.code = 'INVALID_STATUS';
    throw err;
  }

  const updated = await ProdukModel.updatePesanan(id, { status: normalized });
  return updated;
};

const getRingkasanToko = async () => {
  const { rekapPesanan } = await ProdukModel.getAll();
  const activeOrders = rekapPesanan.filter((o) => {
    const st = String(o.status || '').trim().toLowerCase();
    return st !== 'selesai' && st !== 'batal';
  });

  const store = storeState.getState();

  return {
    isFullOrder: store.isFullOrder,
    sumberFullOrder: store.sumberFullOrder,
    estimasiBukaOrder: store.estimasiBukaOrder,
    jamOperasionalText: store.jamOperasionalText,
    isAdminOffline: store.isAdminOffline,
    totalPesananAktif: activeOrders.length,
    totalSemuaPesanan: rekapPesanan.length,
    maxPesananPerMinggu: store.maxPesananPerMinggu,
    menungguDp: activeOrders.filter((o) => o.status === 'Menunggu DP').length,
    prosesDapur: activeOrders.filter((o) => o.status === 'Proses Dapur').length
  };
};

module.exports = {
  STATUS_VALID,
  createPesanan,
  getKatalog,
  getPesananAktif,
  findPesanan,
  updateStatusPesanan,
  getRingkasanToko
};