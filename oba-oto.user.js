// ==UserScript==
// @name         ÖBA Otomatik İlerle
// @namespace    mehmetkaradeniz
// @version      1.24.2
// @description  Video bitince listedeki sıradaki bölümü açar, soru gelince sesli uyarır.
// @author       Mehmet Karadeniz, 2026-2027
// @match        https://*.oba.gov.tr/*
// @match        https://oba.gov.tr/*
// @homepageURL  https://karadenizmehmet-debug.github.io/Oba-oto/
// @updateURL    https://karadenizmehmet-debug.github.io/Oba-oto/oba-oto.user.js
// @downloadURL  https://karadenizmehmet-debug.github.io/Oba-oto/oba-oto.user.js
// @grant        GM_xmlhttpRequest
// @connect      ntfy.sh
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  // Çerçeve (iframe) içinde: yalnızca SCORM/Storyline içeriğinde çalış, gerisini üst sayfa yapar
  if (window.top !== window.self) {
    if (/\/scorm-packages\//.test(location.pathname)) scormModu();
    return;
  }

  const SURUM = 'v1.24.2';
  const ANAHTAR = 'obaOtoIlerleAcik';
  const DUGME_METNI = /^\s*(sonraki|ileri|devam|devam et|next)\b/i;
  // Bölüm bağlantıları süre içerir: "Bölüm 1 (12dk 28sn)"
  const BOLUM_METNI = /\(\s*\d+\s*dk/i;
  const BEKLEME_MS = 2500;

  let acik = localStorage.getItem(ANAHTAR) !== '0';
  let durumYazisi = '';
  let rozetGuncelle = () => {};

  // --- Saklama: ayarlar, günlük, günlük istatistik, eğitim listesi (hepsi bu cihazda) ---
  const oku = (ad, yedek) => { try { return JSON.parse(localStorage.getItem(ad)) || yedek; } catch (e) { return yedek; } };
  const yaz = (ad, deger) => { try { localStorage.setItem(ad, JSON.stringify(deger)); } catch (e) {} };
  const ayar = Object.assign({
    ses: 60, karartmaSn: 30, takilmaDk: 3, soruMetni: true,
    sessiz: false, sessizBas: '23:00', sessizBit: '07:00',
    ozet: true, ozetSaat: '22:00', tema: 'gece'
  }, oku('obaOtoAyar', {}));
  const ayarYaz = (ad, deger) => { ayar[ad] = deger; yaz('obaOtoAyar', ayar); };
  const iki = (n) => String(n).padStart(2, '0');
  const saatYaz = (t) => iki(t.getHours()) + ':' + iki(t.getMinutes());
  const gunYaz = (t) => `${t.getFullYear()}-${iki(t.getMonth() + 1)}-${iki(t.getDate())}`;
  const sureYaz = (sn) => {
    const dk = Math.ceil(sn / 60);
    return dk >= 60 ? `${Math.floor(dk / 60)} sa ${dk % 60} dk` : `${dk} dk`;
  };
  // Sessiz saatler gece yarısını aşabilir (23:00-07:00)
  const sessizMi = () => {
    if (!ayar.sessiz) return false;
    const s = saatYaz(new Date()), b = ayar.sessizBas, e = ayar.sessizBit;
    return b <= e ? s >= b && s < e : s >= b || s < e;
  };
  // Son 50 olay: takılma nedenini tanı metninden görmek için
  const gunlukEkle = (yazi) => {
    const g = oku('obaOtoGunluk', []);
    if (g.length && g[g.length - 1].y === yazi) return;
    const t = new Date();
    g.push({ z: gunYaz(t).slice(5) + ' ' + saatYaz(t) + ':' + iki(t.getSeconds()), b: location.pathname.split('/').pop(), y: yazi });
    yaz('obaOtoGunluk', g.slice(-50));
  };

  // Telefona bildirim (ntfy). Konu adı bu cihazda saklanır, betikte yazmaz.
  const NTFY_ANAHTAR = 'obaOtoNtfyKonu';
  let sonBildirim = { yazi: '', zaman: 0 };
  // Sekme arka plandayken ÖBA videoyu kendisi durdurur; o duruş soru değildir.
  // Gizliyken ve sekmeye dönüşten sonraki 10 sn içinde bildirim gönderme.
  let gorunurZaman = Date.now();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) gorunurZaman = Date.now(); });
  const bildir = (yazi, zorla) => {
    const konu = localStorage.getItem(NTFY_ANAHTAR);
    if (!konu) return false;
    const simdi = Date.now();
    if (!zorla && (document.hidden || simdi - gorunurZaman < 10000)) return false;
    // Aynı mesajı 1 dk içinde tekrar gönderme
    if (!zorla && yazi === sonBildirim.yazi && simdi - sonBildirim.zaman < 60000) return false;
    sonBildirim = { yazi, zaman: simdi };
    gunlukEkle('Bildirim: ' + yazi.split('\n')[0]);
    try {
      GM_xmlhttpRequest({
        method: 'POST',
        url: 'https://ntfy.sh/' + encodeURIComponent(konu),
        data: yazi,
        // Click: bildirime dokununca bu bölüm açılır
        headers: { Title: 'ÖBA Oto', Priority: 'high', Tags: 'bell', Click: location.origin + location.pathname },
        onload: (c) => { if (c.status >= 300) durum('Bildirim gönderilemedi (' + c.status + ')'); },
        onerror: () => durum('Bildirim gönderilemedi, ağ ntfy.sh\'yi engelliyor olabilir')
      });
    } catch (e) { durum('Bildirim gönderilemedi'); }
    return true;
  };

  // SCORM çerçevesinden gelen mesajlar
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || !e.data || !e.data.obaOto) return;
    const m = e.data;
    if (m.tip === 'nabiz') { sonOynama = Date.now(); hareketVar(); kaliciKontrolleriOgren(); }
    if (m.tip === 'durum') durum(m.yazi);
    if (m.tip === 'uyari') {
      sonCerceveUyarisi = Date.now();
      durum(m.yazi);
      bip();
      // Ses 15 sn'de bir tekrarlar; telefona yalnızca yeni soruda ve 10 dk'da bir hatırlatma gider
      if (m.ilk) yeniSoru = true;
      const gecen = Date.now() - sonBildirim.zaman;
      if ((yeniSoru && gecen > 60000) || gecen > HATIRLATMA_MS) {
        if (bildir('❓ ' + m.yazi + (ayar.soruMetni && m.metin ? '\n\n' + m.metin : ''))) yeniSoru = false;
      }
    }
    if (m.tip === 'bitti') { durum('İçerik bitti, sonraki bölüme geçiliyor'); ilerle(); }
  });

  // --- Takılma bekçisi: sayfa görünürken uzun süre hiçbir şey oynamazsa bir kez haber ver ---
  const HATIRLATMA_MS = 10 * 60000;
  let yeniSoru = false;
  let sonOynama = 0; // içeriğin gerçekten oynadığı son an
  let sonHareket = Date.now();
  let sonVideoToplami = -1;
  let sonCerceveUyarisi = 0;
  let takilmaBildirildi = false;
  let egitimBitti = false;
  const hareketVar = () => { sonHareket = Date.now(); takilmaBildirildi = false; };
  const takilmaKontrol = () => {
    const videolar = [...document.querySelectorAll('video')];
    const toplam = videolar.reduce((a, v) => a + v.currentTime, 0);
    if (toplam !== sonVideoToplami) { sonVideoToplami = toplam; if (toplam > 0) sonOynama = Date.now(); hareketVar(); }
    if (document.hidden) { hareketVar(); return; } // sekme arkadayken duruş normaldir
    const icerikVar = videolar.length > 0 || !!document.querySelector('iframe[src*="scorm-packages"]');
    if (!acik) { hareketVar(); return; }
    if (!ayar.takilmaDk || !icerikVar || egitimBitti || takilmaBildirildi || uyariDongusu) return;
    if (Date.now() - sonCerceveUyarisi < 30000) { sonHareket = Date.now(); return; } // soru uyarısı zaten çalıyor
    if (Date.now() - sonHareket < ayar.takilmaDk * 60000) return;
    takilmaBildirildi = true;
    durum(`${ayar.takilmaDk} dakikadır ilerleme yok: ekrana bak`);
    bip();
    bildir(`⚠️ ${ayar.takilmaDk} dakikadır ilerleme yok, ekrana bak`);
  };

  const durum = (yazi) => {
    durumYazisi = yazi;
    console.log('[ÖBA Oto]', yazi);
    if (yazi && !/^Slayt %/.test(yazi)) gunlukEkle(yazi);
    rozetGuncelle();
  };

  // Sadece üst pencerede aç/kapa rozeti göster
  if (window.top === window.self) {
    const kutu = document.createElement('div');
    kutu.id = 'oba-oto-rozet';
    Object.assign(kutu.style, {
      position: 'fixed', bottom: '12px', right: '12px', zIndex: 2147483647,
      display: 'flex', gap: '6px', alignItems: 'flex-end'
    });
    const tani = document.createElement('div');
    tani.textContent = '?';
    Object.assign(tani.style, {
      background: '#334', color: '#fff', borderRadius: '8px', padding: '6px 10px',
      font: 'bold 13px sans-serif', cursor: 'pointer', boxShadow: '0 2px 6px #0005'
    });
    tani.title = 'Tanı bilgisini kopyala';
    tani.onclick = async () => {
      const metin = taniMetni();
      try { await navigator.clipboard.writeText(metin); durum('Tanı kopyalandı, Claude\'a yapıştır'); }
      catch (e) { prompt('Kopyala:', metin); }
    };
    const disli = document.createElement('div');
    disli.textContent = '⚙';
    Object.assign(disli.style, {
      background: '#334', color: '#fff', borderRadius: '8px', padding: '6px 10px',
      font: 'bold 13px sans-serif', cursor: 'pointer', boxShadow: '0 2px 6px #0005'
    });
    disli.title = 'Ayarlar';
    disli.onclick = () => panelAc();
    const rozet = document.createElement('div');
    rozetGuncelle = () => {
      const ozet = egitimOzeti();
      rozet.textContent = (acik ? '▶ Oto-ilerle: AÇIK' : '⏸ Oto-ilerle: KAPALI') + ' · ' + SURUM +
        (ozet ? '\n' + ozet : '') + (durumYazisi ? '\n' + durumYazisi : '');
      rozet.style.background = acik ? '#1b7f3b' : '#777';
    };
    Object.assign(rozet.style, {
      color: '#fff', padding: '6px 10px', borderRadius: '8px', whiteSpace: 'pre-line',
      font: '13px sans-serif', cursor: 'pointer', boxShadow: '0 2px 6px #0005', maxWidth: '70vw'
    });
    // Uzun basış ayarları açar, kısa basış açar/kapatır
    let basis = null;
    let uzunBasildi = false;
    rozet.addEventListener('pointerdown', () => {
      uzunBasildi = false;
      basis = setTimeout(() => { uzunBasildi = true; panelAc(); }, 600);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((t) => rozet.addEventListener(t, () => clearTimeout(basis)));
    rozet.addEventListener('contextmenu', (e) => e.preventDefault());
    rozet.style.userSelect = 'none';
    rozet.onclick = () => {
      if (uzunBasildi) { uzunBasildi = false; return; }
      acik = !acik;
      localStorage.setItem(ANAHTAR, acik ? '1' : '0');
      rozetGuncelle();
    };
    kutu.append(tani, disli, rozet);
    document.body.appendChild(kutu);
  }

  const gorunur = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  };

  // Bölüm adları süre içerir: "Giriş (1dk 26sn)". Metin düğümünden bul, etiket türüne bakma.
  const bolumler = () => {
    const sonuc = [];
    const gezgin = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = gezgin.nextNode())) {
      if (!BOLUM_METNI.test(n.nodeValue)) continue;
      const el = n.parentElement;
      if (!el || el.closest('#oba-oto-rozet') || sonuc.includes(el)) continue;
      if (gorunur(el)) sonuc.push(el);
    }
    return sonuc;
  };

  // Bölümün satırı: içinde yalnızca bu bölüm olan en büyük üst öğe
  const satirBul = (el, liste) => {
    let satir = el;
    while (satir.parentElement && satir.parentElement !== document.body &&
           liste.filter((x) => satir.parentElement.contains(x)).length === 1) {
      satir = satir.parentElement;
    }
    return satir;
  };

  // Kilitli / soluk mu? (henüz açılmamış bölümler soluk görünür)
  const kilitli = (el, satir) => {
    for (let e = el; e && e !== satir.parentElement; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (parseFloat(s.opacity) < 0.8 || s.pointerEvents === 'none') return true;
      if (/disabled|locked|pasif|kilit|passive/i.test(e.getAttribute('class') || '')) return true;
      if (e.getAttribute('aria-disabled') === 'true' || e.hasAttribute('disabled')) return true;
    }
    const renk = getComputedStyle(el).color.match(/[\d.]+/g);
    if (renk && renk.length >= 4 && parseFloat(renk[3]) < 0.7) return true;
    return false;
  };

  // Satırdaki simgede tik (check) varsa bölüm izlenmiş
  const tamamlandi = (satir) => {
    for (const e of satir.querySelectorAll('*')) {
      const sinif = (e.getAttribute('class') || '') + ' ' + (e.getAttribute('data-icon') || '') +
        ' ' + (e.getAttribute('src') || '') + ' ' + (e.getAttribute('alt') || '');
      if (/check|tick|complete|tamam|done|izlendi/i.test(sinif)) return true;
    }
    return /[✓✔]|check_circle/.test(satir.textContent);
  };

  const bolumDurumlari = () => {
    const liste = bolumler();
    return liste.map((el) => {
      const satir = satirBul(el, liste);
      return { el, satir, bitti: tamamlandi(satir), kilit: kilitli(el, satir) };
    });
  };

  // --- ÖBA oynatma sayfasına özel (a.course-player-object-item listesi) ---
  // Simge metni: check_circle = bitti, timelapse = yarım, radio_button_unchecked = başlanmadı
  // isDisabled sınıfı = kilitli
  const obaListesi = () => [...document.querySelectorAll('a.course-player-object-item')];
  const obaKilitli = (a) => a.classList.contains('isDisabled');
  const obaSimge = (a) => {
    const birim = a.closest('.meta-info-unit');
    return birim ? birim.querySelector('.icon') : null;
  };
  // Şu anki bölüm: adres eşleşmesi, yoksa simgesi yeşil (text-success) olan
  const obaSuanki = (liste) => {
    const i = liste.findIndex((a) => a.pathname === location.pathname);
    if (i >= 0) return i;
    return liste.findIndex((a) => { const ic = obaSimge(a); return ic && ic.classList.contains('text-success'); });
  };
  const obaBitti = (a) => { const ic = obaSimge(a); return !!ic && /check_circle/.test(ic.textContent); };

  // "(1sa 12dk 28sn)" biçimindeki süreyi saniyeye çevirir
  const sureSn = (metin) => {
    const m = /\(\s*(?:(\d+)\s*sa\w*\s*)?(?:(\d+)\s*dk\s*)?(?:(\d+)\s*sn\s*)?\)/i.exec(metin || '');
    return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
  };
  const kalanSn = (liste) => {
    const toplam = liste.filter((a) => !obaBitti(a)).reduce((t, a) => {
      const birim = a.closest('.meta-info-unit');
      return t + (sureSn(a.textContent) || sureSn(birim && birim.textContent));
    }, 0);
    // Oynayan videonun izlenen kısmını düş
    const v = [...document.querySelectorAll('video')].find((x) => x.duration > 0);
    const i = obaSuanki(liste);
    const izlenen = v && i >= 0 && !obaBitti(liste[i]) ? v.currentTime : 0;
    return Math.max(0, toplam - izlenen);
  };
  // Rozet için: "Bölüm 3/12 · kalan ~45 dk · bitiş ~23:40"
  function egitimOzeti() {
    const liste = obaListesi();
    if (!liste.length) return '';
    const i = obaSuanki(liste);
    const kalan = egitimBitti ? 0 : kalanSn(liste);
    const bitis = kalan && acik && kalan < 86400 ? ' · bitiş ~' + saatYaz(new Date(Date.now() + kalan * 1000)) : '';
    return (i >= 0 ? `Bölüm ${i + 1}/${liste.length}` : `${liste.length} bölüm`) +
      (kalan ? ` · kalan ~${sureYaz(kalan)}` : '') + bitis;
  }

  // --- Eğitim listesi: betik açıkken girilen eğitimler ve kalan süreleri ---
  const egitimAdi = () => {
    const baslik = document.title.replace(/^❓ SORU VAR - /, '').trim();
    if (baslik && !/^(öba|oba|öğretmen bilişim ağı)$/i.test(baslik)) return baslik.slice(0, 80);
    const h = document.querySelector('h1, h2');
    return ((h && h.textContent.trim()) || 'Eğitim').slice(0, 80);
  };
  const egitimKaydet = () => {
    const liste = obaListesi();
    if (!liste.length) return;
    const hepsi = oku('obaOtoEgitimler', {});
    const anahtar = liste[0].pathname; // ilk bölümün adresi eğitimi tanıtır
    if (egitimBitti || liste.every(obaBitti)) {
      if (hepsi[anahtar]) { delete hepsi[anahtar]; yaz('obaOtoEgitimler', hepsi); }
      return;
    }
    const eski = hepsi[anahtar];
    if (eski && eski.url === location.pathname && Date.now() - eski.zaman < 30000) return;
    hepsi[anahtar] = {
      ad: eski ? eski.ad : egitimAdi(), url: location.pathname, biten: liste.filter(obaBitti).length,
      toplam: liste.length, kalan: Math.round(kalanSn(liste)), zaman: Date.now()
    };
    const son = Object.entries(hepsi).sort((a, b) => b[1].zaman - a[1].zaman).slice(0, 30);
    yaz('obaOtoEgitimler', Object.fromEntries(son));
  };

  // --- Günlük özet ---
  const GUN = 'obaOtoGun';
  const bugun = () => {
    const g = oku(GUN, null);
    const t = gunYaz(new Date());
    return g && g.gun === t ? g : { gun: t, sn: 0, bolum: 0, son: '', gonderildi: false };
  };
  const ozetMetni = (g, ad) => {
    const kalan = Object.values(oku('obaOtoEgitimler', {})).reduce((t, e) => t + e.kalan, 0);
    return `📊 ${ad}: ${g.bolum} bölüm, ${sureYaz(g.sn)} izlendi` + (kalan ? `, kalan ${sureYaz(kalan)}` : '');
  };
  const bolumSay = () => {
    const g = bugun();
    if (g.son === location.pathname) return; // yeniden denemelerde iki kez sayma
    g.bolum++;
    g.son = location.pathname;
    yaz(GUN, g);
  };
  let sonTik = Date.now();
  const gunuIsle = () => {
    const simdi = Date.now();
    const gecen = Math.max(0, Math.min(simdi - sonTik, 3000)); // cihaz saati geri alınabilir
    sonTik = simdi;
    // Dün özet saatinde sayfa kapalıydıysa özeti bugün ilk açılışta gönder
    const kayit = oku(GUN, null);
    if (kayit && kayit.gun !== gunYaz(new Date())) {
      if (ayar.ozet && !kayit.gonderildi && kayit.sn >= 60) bildir(ozetMetni(kayit, kayit.gun), true);
      yaz(GUN, bugun());
    }
    const g = bugun();
    let degisti = false;
    if (simdi - sonOynama < 3000) { g.sn += gecen / 1000; degisti = true; }
    if (ayar.ozet && !g.gonderildi && g.sn >= 60 && saatYaz(new Date()) >= ayar.ozetSaat) {
      if (bildir(ozetMetni(g, 'Bugün'), true)) { g.gonderildi = true; degisti = true; }
    }
    if (degisti) yaz(GUN, g);
  };

  const BEKLEYEN = 'obaOtoBekleyen';
  let durusNedeni = ''; // sonraki bölüm açılmadıysa neden: bekle | bitti | kilitli
  let denemeSayisi = 0;

  const obaSonraki = () => {
    durusNedeni = '';
    const liste = obaListesi();
    if (!liste.length) return undefined; // ÖBA listesi yok, genel yönteme geç
    const i = obaSuanki(liste);
    // Şu anki bulunamazsa: bitmemiş ve kilitsiz ilk bölüm (bitmişlere geri dönme)
    const sonraki = i >= 0 ? liste[i + 1] : liste.find((a) => !obaKilitli(a) && !obaBitti(a));
    if (!sonraki) { durusNedeni = 'bitti'; durum('Son bölüm, eğitim bitti'); return null; }
    if (obaKilitli(sonraki)) {
      // ÖBA kilidi birkaç saniye geç açabilir: bekle, olmazsa sayfayı yenile
      denemeSayisi++;
      durusNedeni = 'bekle';
      if (denemeSayisi <= 8) {
        durum(`Sonraki kilitli, bekleniyor (${denemeSayisi}/8)`);
        setTimeout(ilerle, 3000);
      } else if (sessionStorage.getItem(BEKLEYEN + 'Yenilendi') !== location.pathname) {
        // Yalnızca bir kez yenile; yenileme döngüsüne girme
        durum('Kilit açılmadı, sayfa yenileniyor');
        sessionStorage.setItem(BEKLEYEN, location.pathname);
        sessionStorage.setItem(BEKLEYEN + 'Yenilendi', location.pathname);
        location.reload();
      } else {
        durusNedeni = 'kilitli';
        durum('Sonraki bölüm kilitli: bu bölümü bitir');
        denemeSayisi = 0;
      }
      return null;
    }
    denemeSayisi = 0;
    sessionStorage.removeItem(BEKLEYEN + 'Yenilendi');
    return sonraki;
  };

  // İzlenmemiş ve kilitsiz ilk bölüm (ÖBA listesi bulunamazsa genel yöntem)
  const sonrakiBolum = () => {
    const oba = obaSonraki();
    if (oba !== undefined) return oba;
    const d = bolumDurumlari();
    const hedef = d.find((b) => !b.bitti && !b.kilit);
    if (!hedef) {
      durum(`Bulunamadı (bölüm ${d.length}, biten ${d.filter((b) => b.bitti).length}, kilitli ${d.filter((b) => b.kilit).length})`);
      return null;
    }
    return hedef.el;
  };

  // Tanı bilgisi: ilk izlenmemiş satırın HTML'i (bana göndermek için)
  const taniMetni = () => {
    const d = bolumDurumlari();
    const satirlar = d.slice(0, 6).map((b, i) =>
      `#${i} bitti=${b.bitti} kilit=${b.kilit} | ${b.satir.outerHTML.replace(/\s+/g, ' ').slice(0, 700)}`);
    // Etkileşimli içerikler (Storyline vb.) iframe içinde açılır: kaynaklarını ve düğmelerini listele
    const cerceveler = [...document.querySelectorAll('iframe')].map((f, i) => {
      let ic = 'erişilemiyor (başka alan adı)';
      try {
        const doc = f.contentDocument;
        if (doc) {
          const dugmeler = [...doc.querySelectorAll('button, [role="button"], a, [tabindex]')]
            .filter((e) => e.getBoundingClientRect().width > 0)
            .slice(0, 25)
            .map((e) => `${e.tagName.toLowerCase()}#${e.id || '-'}.${String(e.className || '').slice(0, 40)} "${(e.innerText || e.getAttribute('aria-label') || '').trim().slice(0, 40)}"`);
          ic = `video=${doc.querySelectorAll('video').length} audio=${doc.querySelectorAll('audio').length}\n   ` + dugmeler.join('\n   ');
        }
      } catch (e) {}
      return `iframe#${i} ${f.src}\n   ${ic}`;
    });
    const ol = obaListesi();
    const obaBilgi = `oba-liste=${ol.length} şu-an=${obaSuanki(ol)} ` +
      ol.slice(0, 12).map((a) => `[${a.pathname.split('/').pop()}${obaKilitli(a) ? ' kilitli' : ''}]`).join(' ');
    const gunluk = oku('obaOtoGunluk', []).map((g) => `${g.z} [${g.b}] ${g.y}`).join('\n');
    return `ÖBA Oto tanı ${SURUM} ${location.pathname}\n${navigator.userAgent}\nayar=${JSON.stringify(ayar)}\nbölüm=${d.length}\n${obaBilgi}\n` + satirlar.join('\n\n') +
      `\n\nIFRAME (${cerceveler.length})\n` + cerceveler.join('\n') + `\n\nGÜNLÜK\n${gunluk}`;
  };

  const sonrakiDugmesi = () => {
    const adaylar = document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]');
    for (const el of adaylar) {
      const metin = (el.innerText || el.value || el.getAttribute('aria-label') || el.title || '').trim();
      if (DUGME_METNI.test(metin) && gorunur(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true') {
        return el;
      }
    }
    return null;
  };

  // Ekranda soru (seçenek / metin kutusu) varsa tıklama yapma, uyar
  // Sayfanın kendi kontrolleri (menü, oynatıcı ayarı, içerik oynarken de ekranda duran
  // onay kutusu / açılır liste) soru değildir.
  const kaliciKontroller = new WeakSet();
  const kaliciKontrolleriOgren = () =>
    document.querySelectorAll('input[type="checkbox"], select').forEach((e) => { if (gorunur(e)) kaliciKontroller.add(e); });
  const soruVar = () => {
    if ([...document.querySelectorAll('video')].some((v) => !v.paused && !v.ended && v.currentTime > 0)) {
      kaliciKontrolleriOgren();
      return false; // video oynuyor, beklenen bir şey yok
    }
    return [...document.querySelectorAll('input[type="radio"], input[type="checkbox"], textarea, select')]
      .some((e) => gorunur(e) && !kaliciKontroller.has(e) && !e.closest('header, nav, footer, .video-js, .plyr'));
  };

  // Bildirime eklenecek soru metni: bütün seçenekleri içeren en yakın kutu, soru kökü dahil
  const soruMetniBul = () => {
    const k = [...document.querySelectorAll('input[type="radio"], input[type="checkbox"], textarea, select')]
      .filter((e) => gorunur(e) && !kaliciKontroller.has(e) && !e.closest('header, nav, footer, .video-js, .plyr'));
    if (!k.length) return '';
    let kutu = k[0].parentElement;
    while (kutu && kutu !== document.body && !k.every((e) => kutu.contains(e))) kutu = kutu.parentElement;
    const secenekler = (kutu ? kutu.innerText : '').trim().length;
    for (let u = kutu; u && u !== document.body; u = u.parentElement) {
      if (u.innerText.trim().length > secenekler + 10) { kutu = u; break; }
    }
    if (!kutu || kutu === document.body) return '';
    return kutu.innerText.split('\n').map((x) => x.trim()).filter(Boolean).join('\n').slice(0, 800);
  };

  let ses = null;
  let uyariDongusu = null;

  // Kullanıcı sayfaya ilk dokunduğunda sesi hazırla (tarayıcılar ilk etkileşimi ister)
  const sesHazirla = () => {
    try {
      if (!ses) ses = new (window.AudioContext || window.webkitAudioContext)();
      if (ses.state === 'suspended') ses.resume();
    } catch (e) {}
  };
  ['click', 'touchstart', 'keydown'].forEach((t) =>
    document.addEventListener(t, sesHazirla, { capture: true, passive: true })
  );

  const bip = () => {
    if (sessizMi()) return; // sessiz saatte yalnızca telefon bildirimi gider
    sesHazirla();
    if (!ses) return;
    [0, 0.25, 0.5].forEach((gecikme) => {
      const o = ses.createOscillator();
      const g = ses.createGain();
      o.frequency.value = 880;
      g.gain.value = ayar.ses / 100;
      o.connect(g);
      g.connect(ses.destination);
      o.start(ses.currentTime + gecikme);
      o.stop(ses.currentTime + gecikme + 0.15);
    });
    try { navigator.vibrate && navigator.vibrate([300, 150, 300]); } catch (e) {}
  };

  // Soru ekrandan kalkana kadar her 5 sn'de bir uyar
  const uyar = () => {
    if (uyariDongusu) return;
    const eskiBaslik = document.title.replace(/^❓ SORU VAR - /, '');
    document.title = '❓ SORU VAR - ' + eskiBaslik;
    durum('Soru var, cevap bekleniyor');
    bip();
    const metin = ayar.soruMetni ? soruMetniBul() : '';
    bildir('❓ Soru geldi, cevap bekleniyor' + (metin ? '\n\n' + metin : ''));
    uyariDongusu = setInterval(() => {
      if (!soruVar()) {
        clearInterval(uyariDongusu);
        uyariDongusu = null;
        document.title = eskiBaslik;
        durum('');
        return;
      }
      bip();
    }, 5000);
  };

  let ilerliyor = false;
  const ilerle = () => {
    if (!acik || ilerliyor) return;
    ilerliyor = true;
    setTimeout(() => {
      ilerliyor = false;
      if (soruVar()) { uyar(); return; }
      const hedef = sonrakiDugmesi() || sonrakiBolum();
      if (!hedef) {
        if (durusNedeni === 'bekle') return; // kilidin açılması bekleniyor, durmadı
        if (durusNedeni === 'bitti') {
          if (!egitimBitti) { egitimBitti = true; bolumSay(); egitimKaydet(); bip(); bildir('🎉 Eğitim bitti, son bölüm tamamlandı', true); }
          return;
        }
        const yazi = durusNedeni === 'kilitli' ? '⏹ Durdu: sonraki bölüm kilitli' : '⏹ Durdu: açılacak sonraki bölüm bulunamadı';
        if (yazi !== sonBildirim.yazi || Date.now() - sonBildirim.zaman > HATIRLATMA_MS) bildir(yazi);
        return;
      }
      const ad = (hedef.textContent || hedef.value || '').trim().slice(0, 40);
      bolumSay();
      durum('Açılıyor: ' + ad);
      hedef.scrollIntoView({ block: 'center' });
      const tik = hedef.closest('a, button, [role="button"], [onclick]') || hedef;
      tik.click();
      // Tıklama sayfayı değiştirmezse bağlantıya doğrudan git
      if (tik.href) setTimeout(() => { if (location.href !== tik.href) location.href = tik.href; }, 3000);
      setTimeout(videolariBagla, 1500);
    }, BEKLEME_MS);
  };

  // Video başta duruyorsa başlatmayı dene. Tarayıcı sesli otomatik oynatmayı
  // engelleyebilir; o zaman ekrana ilk dokunuşta ya da sayfaya dönüşte tekrar dener.
  const oynatmayiDene = () => {
    if (!acik) return;
    document.querySelectorAll('video').forEach((v) => {
      if (!v.paused || v.ended || v.currentTime > 1) return; // kullanıcı ortada durdurduysa dokunma
      try {
        const oynat = v.play();
        if (oynat && oynat.then) oynat.then(() => durum(''), () => durum('Oynat\'a bir kez dokun'));
      } catch (e) {}
    });
  };
  ['touchend', 'click'].forEach((t) => document.addEventListener(t, () => setTimeout(oynatmayiDene, 300), true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') setTimeout(oynatmayiDene, 500);
  });

  const videolariBagla = () => {
    document.querySelectorAll('video').forEach((v) => {
      if (v.dataset.obaOto) return;
      v.dataset.obaOto = '1';
      v.addEventListener('ended', ilerle);
    });
    oynatmayiDene();
  };

  // Yedek: "ended" olayı kaçarsa bitmiş videoyu yoklamayla yakala
  let bitikSure = 0;
  let sonYol = location.pathname;
  setInterval(() => {
    videolariBagla();
    // Sayfa yenilenmeden başka bölüme/eğitime geçildiyse bitiş durumunu sıfırla
    if (location.pathname !== sonYol) { sonYol = location.pathname; egitimBitti = false; hareketVar(); }
    rozetGuncelle();
    egitimKaydet();
    takilmaKontrol();
    gunuIsle();
    if (!acik) return;
    if (soruVar()) { uyar(); return; }
    const v = document.querySelector('video');
    const bitti = v && (v.ended || (v.duration > 0 && v.duration - v.currentTime < 0.5 && v.paused));
    bitikSure = bitti ? bitikSure + 1 : 0;
    if (bitikSure % 30 === 3) ilerle(); // ~6 sn bitmiş durumda kaldıysa, sonra dakikada bir yeniden
  }, 2000);

  // --- Ekranı açık tut + karartma (yalnızca üst pencerede) ---
  if (window.top === window.self) {
    let kilit = null;

    const ekraniAcikTut = async () => {
      if (!acik || kilit || document.visibilityState !== 'visible' || !navigator.wakeLock) return;
      try {
        kilit = await navigator.wakeLock.request('screen');
        kilit.addEventListener('release', () => { kilit = null; });
      } catch (e) {}
    };
    document.addEventListener('visibilitychange', ekraniAcikTut);
    ['click', 'touchstart'].forEach((t) => document.addEventListener(t, ekraniAcikTut, { capture: true, passive: true }));
    setInterval(ekraniAcikTut, 10000);

    const perde = document.createElement('div');
    Object.assign(perde.style, {
      position: 'fixed', inset: '0', background: '#000', zIndex: 2147483647,
      display: 'none', color: '#1a1a1a', font: '13px sans-serif',
      alignItems: 'center', justifyContent: 'center', textAlign: 'center'
    });
    perde.textContent = 'ÖBA Oto çalışıyor · açmak için dokun';
    document.body.appendChild(perde);

    let sonDokunma = Date.now();
    const tamEkran = () => {
      const k = document.documentElement;
      if (document.fullscreenElement || !k.requestFullscreen) return;
      k.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
    };
    const rozetKutusu = () => document.getElementById('oba-oto-rozet');
    const kartart = () => {
      perde.style.display = 'flex';
      const k = rozetKutusu(); if (k) k.style.display = 'none'; // rozet de ışık yakmasın
    };
    const perdeKaldir = (e) => {
      sonDokunma = Date.now();
      if (perde.style.display !== 'none') {
        perde.style.display = 'none';
        const k = rozetKutusu(); if (k) k.style.display = 'flex';
        // Tam ekrana geç: sonraki karartma durum çubuğu ve adres çubuğu dahil tüm ekranı kaplar
        tamEkran();
        if (e && e.target === perde) { e.preventDefault(); e.stopPropagation(); }
      }
    };
    perde.addEventListener('touchstart', perdeKaldir, { passive: false });
    perde.addEventListener('click', perdeKaldir);
    ['touchstart', 'click', 'keydown', 'scroll', 'pointermove'].forEach((t) =>
      document.addEventListener(t, () => { sonDokunma = Date.now(); }, { capture: true, passive: true }));

    setInterval(() => {
      const soru = uyariDongusu !== null;
      if (soru) { if (perde.style.display !== 'none') perdeKaldir(); return; } // soru varsa ekran görünsün
      // Yalnızca sayfada video oynarken karart. Etkileşimli içeriklerde (iframe) dokunuşlar
      // buraya ulaşmaz; orada karartma kullanıcıyı kör eder.
      const oynayan = [...document.querySelectorAll('video')].some((v) => !v.paused && !v.ended);
      const iframeIcinde = document.activeElement && document.activeElement.tagName === 'IFRAME';
      if (!oynayan || iframeIcinde) { sonDokunma = Date.now(); return; }
      if (panel) { sonDokunma = Date.now(); return; }
      if (acik && ayar.karartmaSn && perde.style.display === 'none' && Date.now() - sonDokunma > ayar.karartmaSn * 1000) kartart();
    }, 1000);
  }
  // --- Ayar paneli ---
  // Gölge kök içinde durur: ÖBA'nın stili paneli bozmaz, paneldeki kutular da soru sanılmaz.
  // Stil satır içidir, çünkü sayfanın güvenlik kuralı <style> eklemeyi engelleyebilir.
  let panel = null;
  function panelKapat() { if (panel) { panel.remove(); panel = null; } }
  function panelAc() {
    panelKapat();
    const gece = ayar.tema === 'gece';
    const r = gece
      ? { zemin: '#1b232b', yazi: '#e6ebef', soluk: '#9aa7b3', cizgi: '#33404c', ana: '#2ea05a' }
      : { zemin: '#ffffff', yazi: '#1d2730', soluk: '#5d6b78', cizgi: '#dfe4e8', ana: '#1b7f3b' };
    const el = (tur, stil, metin, ozellik) => {
      const e = document.createElement(tur);
      Object.assign(e.style, stil || {});
      if (metin) e.textContent = metin;
      return Object.assign(e, ozellik || {});
    };
    const dugmeStil = {
      background: 'transparent', color: r.yazi, border: '1px solid ' + r.cizgi, borderRadius: '8px',
      minHeight: '40px', minWidth: '40px', padding: '0 10px', font: '14px sans-serif', cursor: 'pointer'
    };
    const dugme = (metin, tikla, baslik) => el('button', dugmeStil, metin, { type: 'button', onclick: tikla, title: baslik || '' });

    panel = el('div', { position: 'fixed', inset: '0', zIndex: 2147483647 });
    panel.id = 'oba-oto-panel';
    const kok = panel.attachShadow({ mode: 'open' });
    const arka = el('div', {
      position: 'fixed', inset: '0', background: '#0008', display: 'flex',
      alignItems: 'flex-end', justifyContent: 'center'
    });
    arka.onclick = (e) => { if (e.target === arka) panelKapat(); };
    const kart = el('div', {
      background: r.zemin, color: r.yazi, colorScheme: gece ? 'dark' : 'light', width: '100%', maxWidth: '460px',
      maxHeight: '85vh', overflowY: 'auto', boxSizing: 'border-box', padding: '0 16px 20px',
      borderRadius: '16px 16px 0 0', font: '15px/1.4 sans-serif', textAlign: 'left'
    });

    const ust = el('div', {
      display: 'flex', gap: '6px', alignItems: 'center', position: 'sticky', top: '0',
      background: r.zemin, padding: '12px 0', borderBottom: '1px solid ' + r.cizgi
    });
    const ad = el('b', { flex: '1', fontSize: '17px' }, 'ÖBA Oto ');
    ad.append(el('small', { color: r.soluk, fontWeight: '400' }, SURUM));
    ust.append(
      ad,
      dugme(gece ? '☀️' : '🌙', () => { ayarYaz('tema', gece ? 'gunduz' : 'gece'); panelAc(); }, 'Gece / gündüz'),
      dugme('Paylaş', async (e) => {
        const url = 'https://karadenizmehmet-debug.github.io/Oba-oto/';
        const hedef = e.currentTarget;
        try {
          if (navigator.share) await navigator.share({ title: 'ÖBA Oto', url });
          else { await navigator.clipboard.writeText(url); hedef.textContent = 'Kopyalandı'; }
        } catch (h) {}
      }),
      dugme('✕', panelKapat, 'Kapat')
    );
    kart.append(ust);

    const baslik = (metin) => kart.append(el('div', { color: r.soluk, fontSize: '13px', fontWeight: '700', margin: '16px 0 4px' }, metin));
    const satir = (metin, ...kontroller) => {
      const s = el('label', { display: 'flex', alignItems: 'center', gap: '10px', minHeight: '44px' });
      s.append(el('span', { flex: '1' }, metin), ...kontroller);
      kart.append(s);
    };
    const girdiStil = {
      background: 'transparent', color: r.yazi, border: '1px solid ' + r.cizgi, borderRadius: '8px',
      height: '38px', padding: '0 8px', font: '15px sans-serif', boxSizing: 'border-box'
    };
    const kutucuk = (a) => el('input', { width: '22px', height: '22px', accentColor: r.ana }, '',
      { type: 'checkbox', checked: ayar[a], onchange: (e) => ayarYaz(a, e.target.checked) });
    const saat = (a) => el('input', girdiStil, '',
      { type: 'time', value: ayar[a], onchange: (e) => { if (e.target.value) ayarYaz(a, e.target.value); } });
    const sayi = (a, enAz, enCok) => el('input', Object.assign({}, girdiStil, { width: '80px' }), '',
      { type: 'number', min: enAz, max: enCok, value: ayar[a], onchange: (e) => {
        const n = Math.min(enCok, Math.max(enAz, Math.round(+e.target.value || 0)));
        e.target.value = n;
        ayarYaz(a, n);
      } });

    baslik('Telefon bildirimi');
    const konu = el('input', Object.assign({}, girdiStil, { width: '55%' }), '', {
      type: 'text', value: localStorage.getItem(NTFY_ANAHTAR) || '', placeholder: 'boşsa kapalı', autocomplete: 'off',
      onchange: (e) => {
        const k = e.target.value.trim();
        if (k) localStorage.setItem(NTFY_ANAHTAR, k); else localStorage.removeItem(NTFY_ANAHTAR);
      }
    });
    satir('ntfy konusu', konu);
    satir('Soru metnini de gönder', kutucuk('soruMetni'));
    satir('Günlük özet', saat('ozetSaat'), kutucuk('ozet'));
    const deneSatiri = el('div', { display: 'flex', gap: '8px', flexWrap: 'wrap', margin: '4px 0' });
    const gonder = (metin) => (e) => { e.currentTarget.textContent = bildir(metin(), true) ? 'Gönderildi' : 'Önce konu yaz'; };
    deneSatiri.append(
      dugme('Bildirimi dene', gonder(() => '✅ ÖBA Oto bildirim testi')),
      dugme('Özeti şimdi gönder', gonder(() => ozetMetni(bugun(), 'Bugün')))
    );
    kart.append(deneSatiri);

    baslik('Ses');
    satir('Ses düzeyi', el('input', { width: '50%', accentColor: r.ana }, '',
      { type: 'range', min: 0, max: 100, value: ayar.ses, onchange: (e) => { ayarYaz('ses', +e.target.value); bip(); } }));
    satir('Sessiz saatler', saat('sessizBas'), saat('sessizBit'), kutucuk('sessiz'));

    baslik('Süreler (0 = kapalı)');
    satir('Ekranı karart (sn)', sayi('karartmaSn', 0, 600));
    satir('Takılma uyarısı (dk)', sayi('takilmaDk', 0, 60));

    baslik('Yarım kalan eğitimler');
    const egitimler = Object.entries(oku('obaOtoEgitimler', {})).sort((a, b) => b[1].zaman - a[1].zaman);
    if (!egitimler.length) kart.append(el('div', { color: r.soluk }, 'Henüz yok. Betik açıkken girdiğin eğitimler burada listelenir.'));
    egitimler.forEach(([anahtar, e]) => {
      const s = el('div', { display: 'flex', gap: '8px', alignItems: 'center', padding: '8px 0', borderBottom: '1px solid ' + r.cizgi });
      const bag = el('a', { flex: '1', color: r.yazi, textDecoration: 'none' }, '', { href: e.url });
      bag.append(
        el('div', { fontWeight: '600' }, e.ad),
        el('div', { color: r.soluk, fontSize: '13px' }, `${e.biten}/${e.toplam} bölüm bitti · kalan ~${sureYaz(e.kalan)}`)
      );
      s.append(bag, dugme('✕', () => {
        const h = oku('obaOtoEgitimler', {});
        delete h[anahtar];
        yaz('obaOtoEgitimler', h);
        s.remove();
      }, 'Listeden çıkar'));
      kart.append(s);
    });
    kart.append(el('div', { color: r.soluk, fontSize: '12px', textAlign: 'center', marginTop: '18px' }, '© Mehmet Karadeniz, 2026-2027'));

    arka.append(kart);
    kok.append(arka);
    document.body.appendChild(panel);
  }

  // Kilit beklenirken yenilendiyse kaldığı yerden devam et
  if (sessionStorage.getItem(BEKLEYEN) === location.pathname) {
    sessionStorage.removeItem(BEKLEYEN);
    setTimeout(ilerle, 3000);
  }
  videolariBagla();
  rozetGuncelle();

  // --- SCORM / Articulate Storyline içeriği (iframe içinde çalışır) ---
  // Slayt zaman çizelgesi bitince oynatıcının SONRAKİ düğmesine basar. Slaytta tek bir
  // "Başla/Devam" düğmesi varsa ona basar. Birden çok etkileşim ya da soru varsa
  // dokunmaz, üst sayfaya uyarı gönderir: o adımları kullanıcı yapar.
  function scormModu() {
    const ust = (m) => { try { window.top.postMessage(Object.assign({ obaOto: true }, m), location.origin); } catch (e) {} };
    const acikMi = () => localStorage.getItem('obaOtoIlerleAcik') !== '0';
    const gor = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const pasif = (el) => el.disabled || el.getAttribute('aria-disabled') === 'true' ||
      /disabled|cs-disabled/i.test(String(el.className || ''));

    const ilerleme = () => {
      const r = document.querySelector('#seek input');
      if (!r) return null;
      const max = parseFloat(r.max || r.getAttribute('aria-valuemax') || '100');
      const v = parseFloat(r.value || r.getAttribute('aria-valuenow') || '0');
      return max > 0 ? v / max : null;
    };

    const sonrakiDugme = () => [...document.querySelectorAll('button, [role="button"]')].find((b) => {
      const ad = (b.id + ' ' + (b.getAttribute('aria-label') || '') + ' ' + (b.innerText || '')).toLocaleLowerCase('tr');
      return /(^|\s)(next|sonraki|ileri)/.test(ad) && gor(b) && !pasif(b);
    });

    const soruVar = () => [...document.querySelectorAll(
      'input[type="radio"], input[type="checkbox"], input[type="text"], textarea, [role="radio"], [role="checkbox"]')]
      .some((e) => gor(e) && !e.closest('#playback-controls, #outline-panel, #seek'));

    // Sürükle-bırak / eşleştirme soruları radyo düğmesi içermez
    const surukleVar = () => [...document.querySelectorAll(
      '.slide-container [aria-grabbed], .slide-container [aria-dropeffect], .slide-container [draggable="true"], ' +
      '.slide-container [aria-roledescription*="sürük" i], .slide-container [aria-roledescription*="drag" i]')]
      .some(gor);

    // Storyline "Geçersiz Yanıt" / "soruyu tamamlamanız gerekir" penceresi
    const uyariPenceresi = () => /ge[çc]ersiz yan[ıi]t|tamamlaman[ıi]z gerekir|must complete|incomplete/i
      .test(document.body.innerText || '');

    // Soru slaytında SONRAKİ düğmesi "GÖNDER" olur; ona basmak cevabı gönderir
    const gonderDugmesi = (b) => b && /g[öo]nder|submit/i
      .test(((b.getAttribute('aria-label') || '') + ' ' + (b.innerText || '')));

    const soruSlayti = () => soruVar() || surukleVar() || uyariPenceresi() || gonderDugmesi(sonrakiDugme());

    // Adı boş düğmeler ve video nesnelerinin oynat düğmeleri (…-button, yanında .mp4) etkileşim sayılmaz
    // Bildirim için soru metni. Storyline yazıyı SVG'ye çizer; innerText boşsa textContent kullan.
    const soruMetni = () => {
      const kap = document.querySelector('.slide-container') || document.body;
      const satirlar = [];
      const ekle = (t) => {
        const y = (t || '').replace(/\s+/g, ' ').trim();
        if (y && !satirlar.some((x) => x.includes(y))) satirlar.push(y);
      };
      (kap.innerText || kap.textContent || '').split('\n').forEach(ekle);
      kap.querySelectorAll('[role="radio"], [role="checkbox"], input[type="radio"], input[type="checkbox"]')
        .forEach((e) => ekle(e.getAttribute('aria-label')));
      return satirlar.join('\n').slice(0, 800);
    };

    const slaytDugmeleri = () => [...document.querySelectorAll('.slide-container button, .slide-container [role="button"], button.acc-button')]
      .filter((b) => {
        if (!gor(b) || pasif(b)) return false;
        const ad = ((b.getAttribute('aria-label') || '') + ' ' + (b.innerText || b.textContent || '')).trim();
        if (!ad) return false;
        const es = b.id && b.id.endsWith('-button') && document.getElementById(b.id.slice(0, -7));
        if (es && /\.(mp4|webm|mov)\b/i.test(es.textContent || '')) return false;
        return true;
      });

    let imza = '';
    let bitikSayac = 0;
    let uyariZamani = 0;
    let sonVideoZamani = -1;
    let sonOzet = '';
    let ileriSayac = 0; // aynı slaytta SONRAKİ'ye kaç kez basıldı
    let oynadi = false; // bu slaytın oynadığı görüldü mü (sayfa açılışında yanlış 'bitti' olmasın)
    let bittiZamani = 0;
    let tiklamaZamani = 0; // SONRAKİ'ye basıldıktan sonra yeni slaytın yüklenmesini bekle
    let sonP = null;
    const bittiGonder = () => {
      if (Date.now() - bittiZamani < 60000) return; // üst sayfa geçemediyse dakikada bir yeniden dene
      bittiZamani = Date.now();
      ust({ tip: 'bitti' });
    };

    // Sekme gizliyken ÖBA videoyu durdurur: bunu bitiş ya da soru sayma
    let gorunurZamani = Date.now();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) gorunurZamani = Date.now(); });

    setInterval(() => {
      if (!acikMi()) return;
      if (document.hidden || Date.now() - gorunurZamani < 6000) { bitikSayac = 0; return; }
      const kap = document.querySelector('.slide-container') || document.body;
      // Slayt değişti mi? Metnin tamamına, video kaynaklarına ve çubuğun başa dönmesine bak:
      // aynı başlıklı ya da metinsiz slaytlar yalnızca metinle ayırt edilemez.
      const p = ilerleme();
      const yeniImza = (kap.innerText || kap.textContent || '') + '|' +
        [...document.querySelectorAll('video')].map((v) => v.currentSrc).join('|');
      const basaDondu = p !== null && sonP !== null && p < sonP - 0.3;
      if (p !== sonP) ust({ tip: 'nabiz' });
      sonP = p;
      if (yeniImza !== imza || basaDondu) {
        imza = yeniImza; bitikSayac = 0; uyariZamani = 0; ileriSayac = 0; bittiZamani = 0; tiklamaZamani = 0;
        // Slaytın sonuna doğru beliren yazı da imzayı değiştirir; o yeni slayt değildir
        if (p === null || p < 0.5) oynadi = false;
      }

      // Zaman çizelgesi bitti mi? İlerleme çubuğuna ve slayttaki videolara bak.
      const oynamis = [...document.querySelectorAll('video')].filter((v) => v.currentTime > 0 && v.duration > 0);
      const videolarBitti = oynamis.length > 0 &&
        oynamis.every((v) => v.ended || v.currentTime >= v.duration - 0.5);
      const videoZamani = oynamis.reduce((a, v) => a + v.currentTime, 0);
      const durgun = oynamis.length > 0 && oynamis.every((v) => v.paused) && videoZamani === sonVideoZamani;
      if (videoZamani !== sonVideoZamani) ust({ tip: 'nabiz' });
      sonVideoZamani = videoZamani;
      if ((p !== null && p > 0.02 && p < 0.95) || oynamis.some((v) => !v.paused)) oynadi = true;
      const bitti = (p !== null && p >= 0.97) || videolarBitti || (p === null && durgun);

      // Durumu rozete yaz (değiştiğinde)
      const yuzde = p !== null ? Math.round(p * 100) : null;
      const ozet = `Slayt %${yuzde === null ? '?' : yuzde}` + (videolarBitti ? ' · video bitti' : '');
      if (ozet !== sonOzet) { sonOzet = ozet; ust({ tip: 'durum', yazi: ozet }); }
      bitikSayac = bitti ? bitikSayac + 1 : 0;
      if (bitikSayac < 2) return; // ~4 sn bitmiş kalsın
      if (Date.now() - tiklamaZamani < 8000) return;

      const uyar = (yazi) => {
        if (Date.now() - uyariZamani < 15000) return;
        const ilk = uyariZamani === 0;
        uyariZamani = Date.now();
        ust({ tip: 'uyari', yazi, ilk, metin: soruMetni() });
      };

      if (soruSlayti()) { uyar('Soru var, cevap bekleniyor'); return; }

      // Son slaytta SONRAKİ etkin görünür ama bir şey yapmaz: 2 basıştan sonra slayt değişmediyse içerik bitti say
      const ileri = sonrakiDugme();
      if (ileri && ileriSayac < 2) {
        ileriSayac++;
        ust({ tip: 'durum', yazi: 'Sonraki slayt' });
        ileri.click();
        tiklamaZamani = Date.now();
        bitikSayac = 0;
        return;
      }
      if (ileri) { bittiGonder(); return; }

      const dugmeler = slaytDugmeleri();
      const ad = (b) => ((b.getAttribute('aria-label') || '') + ' ' + (b.innerText || '')).toLocaleLowerCase('tr');
      if (dugmeler.length === 1 && /ba[sş]la|devam|ileri|sonraki|next|start|t[ıi]kla/i.test(ad(dugmeler[0]))) {
        ust({ tip: 'durum', yazi: 'Başla düğmesine basıldı' });
        dugmeler[0].click();
        bitikSayac = 0;
        return;
      }
      if (dugmeler.length > 0) { uyar('Etkileşim bekleniyor: ekrandaki adımı yap'); return; }

      // Ne sonraki ne düğme var: içerik sonu
      // İçerik sonu: yalnızca bu slayt gerçekten oynadıysa (açılışta takılı kalan eski durumla geçme)
      if (oynadi) bittiGonder();
    }, 2000);
  }
})();
