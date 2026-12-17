const ProdukModel = require('../models/produkModel');
const config = require('../config');
const pesananService = require('../services/pesananService');
const telegramService = require('../services/telegramService');

const MAX_ESTIMASI = 100000000;
const { STATUS_VALID } = pesananService;

function sanitizeText(value) {
  return String(value)
    .replace(/<[^>]*>/g, '')
    .replace(/[<>]/g, '')
    .trim();
}

exports.status = (req, res) => {
  res.json({
    status: 'ok',
    aplikasi: config.appName,
    uptimeDetik: Math.round(process.uptime()),
    waktuServer: new Date().toISOString(),
  });
};

exports.getAll = async (req, res) => {
  try {
    const data = await ProdukModel.getAll();
    res.json({ sukses: true, data });
  } catch (err) {
    res.status(500).json({ sukses: false, pesan: err.message });
  }
};

exports.createPesanan = async (req, res) => {
  try {
    const { pelanggan, kontak, rincian, deadline, estimasiManual } = req.body || {};

    if (
      typeof pelanggan !== 'string' ||
      typeof kontak !== 'string' ||
      typeof rincian !== 'string' ||
      typeof deadline !== 'string'
    ) {
      return res.status(400).json({ sukses: false, pesan: 'Semua kolom bertanda * wajib diisi dengan teks valid!' });
    }

    const cleanPelanggan = sanitizeText(pelanggan);
    const cleanKontak = kontak.trim();
    const cleanRincian = sanitizeText(rincian);
    const cleanDeadline = deadline.trim();

    if (!cleanPelanggan || !cleanKontak || !cleanRincian || !cleanDeadline) {
      return res.status(400).json({ sukses: false, pesan: 'Semua kolom bertanda * wajib diisi!' });
    }

    if (cleanRincian.length > 300) {
      return res.status(400).json({ sukses: false, pesan: 'Rincian pesanan maksimal 300 karakter!' });
    }

    const regexKontak = /^\+?[0-9]{8,15}$/;
    if (!regexKontak.test(cleanKontak)) {
      return res.status(400).json({ sukses: false, pesan: 'Nomor kontak WA tidak valid! Harus berupa angka (8-15 digit).' });
    }

    const regexNama = /^[a-zA-Z\s'.]{2,50}$/;
    if (!regexNama.test(cleanPelanggan)) {
      return res.status(400).json({ sukses: false, pesan: 'Nama pelanggan hanya boleh berisi huruf dan spasi (2-50 karakter)!' });
    }

    const regexTanggal = /^(\d{2}\/\d{2}\/\d{4}|\d{4}-\d{2}-\d{2}|\d{2}\s[A-Za-z]{3}\s\d{4})$/;
    if (!regexTanggal.test(cleanDeadline)) {
      return res.status(400).json({ sukses: false, pesan: 'Format tanggal/deadline tidak valid!' });
    }

    let estimasi = 0;
    const hasManualEstimasi =
      estimasiManual !== undefined &&
      estimasiManual !== null &&
      String(estimasiManual).trim() !== '';

    if (hasManualEstimasi) {
      const angkaManual = Number(estimasiManual);
      if (!Number.isInteger(angkaManual) || angkaManual < 0 || angkaManual > MAX_ESTIMASI) {
        return res.status(400).json({
          sukses: false,
          pesan: `Estimasi harga harus berupa angka bulat antara 0 sampai Rp ${MAX_ESTIMASI.toLocaleString('id-ID')}!`
        });
      }
      estimasi = angkaManual;
    }

    if (estimasi === 0) {
      const rincianLower = cleanRincian.toLowerCase();

      if (rincianLower.includes('20cm')) estimasi += 200000;
      else if (rincianLower.includes('16cm')) estimasi += 150000;
      else if (rincianLower.includes('brownies')) estimasi += 60000;
      else estimasi += 100000;

      let deadlineDate;
      if (cleanDeadline.includes('/')) {
        const [day, month, year] = cleanDeadline.split('/');
        deadlineDate = new Date(`${year}-${month}-${day}`);
      } else {
        deadlineDate = new Date(cleanDeadline);
      }

      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const selisihWaktu = deadlineDate.getTime() - today.getTime();
      const selisihHari = Math.ceil(selisihWaktu / (1000 * 60 * 60 * 24));

      if (selisihHari <= 2) {
        estimasi += 50000;
      }

      const keywordsDesain = ['bunga', 'karakter', 'gradasi', 'tema', 'gambar', 'lukis', 'fondant', 'custom', 'detail', 'tulisan', 'tingkat', 'korea'];
      const keywordsTopping = ['buah', 'macaron', 'praline', 'keju', 'oreo', 'chocochip', 'coklat', 'topper', 'krim', 'almond', 'strawberry', 'cherry'];

      if (keywordsDesain.some(kata => rincianLower.includes(kata))) estimasi += 25000;
      if (keywordsTopping.some(kata => rincianLower.includes(kata))) estimasi += 15000;
    }

    const pesananBaru = await ProdukModel.createPesanan({
  pelanggan: cleanPelanggan,
  kontak: cleanKontak,
  rincian: cleanRincian,
  deadline: cleanDeadline,
  estimasi
});

// Kirim notifikasi ke Telegram (gagal kirim tidak menggagalkan transaksi web)
await telegramService.notifyNewOrder(pesananBaru, 'Form Web');

res.status(201).json({ sukses: true, data: pesananBaru });
  } catch (err) {
    console.error('Error SQL Insert:', err);
    res.status(500).json({ sukses: false, pesan: 'Terjadi kesalahan pada server saat menyimpan pesanan.' });
  }
};

exports.updatePesanan = async (req, res) => {
  try {
    const { id } = req.params;
    if (!/^\d+$/.test(String(id))) {
      return res.status(400).json({ sukses: false, pesan: 'ID pesanan tidak valid!' });
    }

    const { rincian, estimasi, status } = req.body || {};

    let cleanRincian;
    if (rincian !== undefined) {
      if (typeof rincian !== 'string') {
        return res.status(400).json({ sukses: false, pesan: 'Rincian harus berupa teks!' });
      }
      cleanRincian = sanitizeText(rincian);
      if (!cleanRincian || cleanRincian.length > 300) {
        return res.status(400).json({ sukses: false, pesan: 'Rincian tidak boleh kosong dan maksimal 300 karakter!' });
      }
    }

    let finalEstimasi;
    if (estimasi !== undefined && estimasi !== null && String(estimasi).trim() !== '') {
      const parsedEstimasi = Number(estimasi);
      if (!Number.isInteger(parsedEstimasi) || parsedEstimasi < 0 || parsedEstimasi > MAX_ESTIMASI) {
        return res.status(400).json({ sukses: false, pesan: 'Estimasi harga tidak valid!' });
      }
      finalEstimasi = parsedEstimasi;
    }

    if (status !== undefined && !STATUS_VALID.includes(status)) {
      return res.status(400).json({ sukses: false, pesan: 'Status pesanan tidak valid!' });
    }

    const updated = await ProdukModel.updatePesanan(id, {
      rincian: cleanRincian,
      estimasi: finalEstimasi,
      status
    });

    if (!updated) return res.status(404).json({ sukses: false, pesan: 'Pesanan tidak ditemukan' });
    res.json({ sukses: true, data: updated });
  } catch (err) {
    res.status(500).json({ sukses: false, pesan: 'Terjadi kesalahan pada server saat memperbarui pesanan.' });
  }
};

exports.deletePesanan = async (req, res) => {
  try {
    const { id } = req.params;
    if (!/^\d+$/.test(String(id))) {
      return res.status(400).json({ sukses: false, pesan: 'ID pesanan tidak valid!' });
    }

    const deleted = await ProdukModel.deletePesanan(id);
    if (!deleted) return res.status(404).json({ sukses: false, pesan: 'Pesanan tidak ditemukan' });
    res.json({ sukses: true, data: deleted });
  } catch (err) {
    res.status(500).json({ sukses: false, pesan: 'Terjadi kesalahan pada server saat menghapus pesanan.' });
  }
};

exports.clearAll = async (req, res) => {
  try {
    await ProdukModel.clearAllPesanan();
    res.json({ sukses: true, pesan: 'Semua data pesanan berhasil dibersihkan!' });
  } catch (err) {
    res.status(500).json({ sukses: false, pesan: err.message });
  }
};

exports.insertDummy = async (req, res) => {
  try {
    await ProdukModel.insertDummyPesanan();
    res.json({ sukses: true, pesan: 'Data dummy berhasil ditambahkan!' });
  } catch (err) {
    res.status(500).json({ sukses: false, pesan: err.message });
  }
};