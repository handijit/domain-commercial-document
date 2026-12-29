import { mergeTexts } from "@handijitcom/app-kit";
import { TAX_TEXTS } from "@handijitcom/domain-tax";

import type {
  DocumentIssueCode,
  DocumentStatus,
  HoldReason,
  QuoteDecision,
  QuoteOutcome,
} from "../types/model";
import { SCREEN_TEXTS } from "./screen-texts";

/**
 * Every sentence the package shows a user, in Turkish, in one place. A program passes its own
 * words for any of them (`texts` of the service and of `validateDocument`); programmer errors
 * (a fraction where a quantity belongs, a malformed type) stay English and are thrown.
 */
const COMMERCIAL_DOCUMENT_TEXTS = {
  ...SCREEN_TEXTS,
  types: {
    quote: "Teklif",
    proforma: "Proforma fatura",
    sales_order: "Satış siparişi",
    purchase_order: "Alış siparişi",
    sales_dispatch: "Satış irsaliyesi",
    purchase_dispatch: "Alış irsaliyesi",
    sales_invoice: "Satış faturası",
    purchase_invoice: "Alış faturası",
    sales_return: "Satış iade faturası",
    purchase_return: "Alış iade faturası",
    receipt: "Makbuz",
    freelance_receipt: "Serbest meslek makbuzu",
    expense_voucher: "Gider pusulası",
  } as Readonly<Record<string, string>>,
  statuses: {
    draft: "Taslak",
    needs_fix: "Düzeltilecek",
    pending_approval: "Onay bekliyor",
    approved: "Onaylandı",
    final: "Kesinleşti",
    closed: "Kapandı",
    cancelled: "İptal",
    rejected: "Reddedildi",
  } satisfies Record<DocumentStatus, string>,
  outcomes: {
    accepted: "Kabul edildi",
    rejected: "Reddedildi",
    lost: "Kaybedildi",
    superseded: "Yeni sürümü var",
    converted: "Siparişe dönüştü",
  } satisfies Record<QuoteOutcome, string>,
  decisions: {
    accepted: "Onay",
    rejected: "Ret",
    considering: "Düşünüyor",
    lost: "Kaybedildi",
  } satisfies Record<QuoteDecision, string>,
  holds: {
    payment_pending: "Tahsilat bekleniyor",
  } satisfies Record<HoldReason, string>,
  issues: {
    ...TAX_TEXTS.issues,
    TYPE_UNKNOWN: "Belge türü tanınmıyor.",
    DATE_INVALID: "Belge tarihini GG.AA.YYYY biçiminde girin.",
    DUE_BEFORE_DATE: "Vade tarihi belge tarihinden önce olamaz.",
    VALID_UNTIL_BEFORE_DATE: "Geçerlilik tarihi belge tarihinden önce olamaz.",
    ACCOUNT_REQUIRED: "Cariyi seçin.",
    PARTY_REQUIRED: "Belgenin kime düzenlendiğini (unvan) girin.",
    LINES_REQUIRED: "Belgeye en az bir satır girin.",
    LINE_DESCRIPTION_REQUIRED: "Satıra bir açıklama girin.",
    LINE_QUANTITY_ZERO: "Satır miktarı sıfırdan büyük olmalı.",
    UNIT_UNKNOWN: "Birim kodu GİB birim listesinde yok.",
    STOCK_ITEM_REQUIRED: "Stoklu satıra bir kalem (ürün) seçin.",
    DELIVERY_BEFORE_DATE: "Teslim tarihi belge tarihinden önce olamaz.",
    SERIAL_COUNT_MISMATCH:
      "Seri numarası sayısı satırın miktarıyla aynı olmalı (her birime bir seri numarası).",
    SERIAL_DUPLICATE: "Aynı seri numarası belgede birden çok kez yazılmış.",
  } satisfies Record<DocumentIssueCode, string>,
  /** What stops a final invoice from being written as an e-invoice file (`eInvoiceIssues`). */
  eInvoice: {
    NOT_FINAL: "Yalnız kesinleşmiş fatura e-belge dosyası olarak kaydedilir.",
    CANCELLED:
      "İptal edilmiş ya da alıcının reddettiği fatura e-belge dosyası olarak kaydedilmez.",
    NOT_SALES_INVOICE:
      "Yalnız satış faturası ve satış iade faturası e-belge dosyası olarak kaydedilir.",
    INTERNET_SALE:
      "İnternet satışı bilgisi olan fatura e-belge dosyası olarak kaydedilmez.",
    CURRENCY_DIGITS:
      "{currency} tutarları ikiden çok ondalıkla yazılır; GİB tutarları en çok iki ondalıkla alır.",
    RATE_REQUIRED: "Döviz faturasında kur gerekir.",
    TAX_NOT_SUPPORTED:
      "{tax} içeren fatura e-belge dosyası olarak kaydedilmez.",
    INVOICE_TYPE_NOT_SUPPORTED:
      "{type} tipindeki fatura e-belge dosyası olarak kaydedilmez.",
    EXEMPTION_NOT_SUPPORTED:
      "{code} kodlu istisna içeren fatura e-belge dosyası olarak kaydedilmez.",
    SPECIAL_BASE_REQUIRED:
      "Satırda özel matrah kodu ({code}) var ama özel matrahı yazılmamış.",
    INVOICE_TYPE_MIXED:
      "Tevkifatlı, istisnalı ve özel matrahlı satırlar aynı faturada olmaz; bunları ayrı faturalarla kesin.",
    INVOICE_TYPE_MISMATCH:
      "Faturanın tipi ({given}) satırlarına uymuyor; satırlara göre tipi {expected}.",
    RETURNED_REQUIRED:
      "İade faturasında iade edilen faturanın numarası ve tarihi gerekir.",
    RETURNED_INVALID:
      "İade edilen faturanın numarası ABC2026000000001 biçiminde 16 karakter, tarihi geçerli bir gün olmalı.",
    SUPPLIER_TAX_NUMBER:
      "Firmanın vergi numarası (10 haneli VKN ya da 11 haneli T.C. kimlik no) eksik ya da hatalı.",
    SUPPLIER_NAME: "Firmanın unvanı eksik.",
    SUPPLIER_TAX_OFFICE: "Firmanın vergi dairesi eksik.",
    SUPPLIER_ADDRESS: "Firmanın adresinde ilçe ya da il eksik.",
    SUPPLIER_PERSON:
      "T.C. kimlik numarasıyla fatura kesen firmada sahibinin adı ve soyadı gerekir.",
    BUYER_NAME: "Müşterinin adı ya da unvanı eksik.",
    BUYER_TAX_NUMBER:
      "Müşterinin vergi numarası (10 haneli VKN ya da 11 haneli T.C. kimlik no) eksik ya da hatalı.",
    BUYER_PERSON:
      "T.C. kimlik numaralı müşteride ad ve soyad ayrı ayrı gerekir.",
    BUYER_ADDRESS: "Müşterinin adresinde ilçe ya da il eksik.",
    BUYER_FOREIGN:
      "Yurt dışındaki müşterinin faturası e-belge dosyası olarak kaydedilmez.",
    LINE_UNIT: "Satırın birimi yok.",
    PORTAL_EINVOICE_BUYER:
      "Müşteri e-Fatura mükellefi: faturası e-Arşiv portalından değil, e-Fatura olarak kesilir.",
    /** A line's issue: "2. satır: …". */
    lineIssue: "{line}. satır: {message}",
  },
  /**
   * GİB's e-Arşiv portal form, field by field in its order (`eArchivePortalSheet`): the labels
   * the user finds on the portal, in sentence case, and the words of its values.
   */
  eArchivePortal: {
    issueDate: "Düzenlenme tarihi",
    currency: "Para birimi",
    rate: "Döviz - TL kuru",
    invoiceType: "Fatura tipi",
    returnedNumber: "İade edilen fatura no",
    returnedDate: "İade edilen faturanın tarihi",
    taxNumber: "VKN/TCKN",
    name: "Unvan",
    firstName: "Adı",
    lastName: "Soyadı",
    taxOffice: "Vergi dairesi",
    country: "Ülke",
    address: "Adres",
    description: "Mal/hizmet",
    quantity: "Miktar",
    unit: "Birim",
    unitPrice: "Birim fiyat",
    discount: "İskonto tutarı",
    amount: "Mal/hizmet tutarı",
    specialVatBase: "Özel matrah tutarı",
    vatRate: "KDV oranı (%)",
    vatAmount: "KDV tutarı",
    /** A line's tax beside VAT, added on the form by its name. */
    taxRate: "{tax} oranı (%)",
    taxAmount: "{tax} tutarı",
    lineTotal: "Mal/hizmet toplam tutarı",
    discountTotal: "Toplam iskonto",
    vatTotal: "Hesaplanan KDV",
    grandTotal: "Vergiler dahil toplam tutar",
    withholdingTotal: "Tevkif edilen KDV",
    payable: "Ödenecek tutar",
    home: "Türkiye",
    lira: "Türk Lirası",
    /** The portal's invoice types, as its list writes them. */
    types: {
      SATIS: "SATIŞ",
      TEVKIFAT: "TEVKİFAT",
      ISTISNA: "İSTİSNA",
      OZELMATRAH: "ÖZEL MATRAH",
      IADE: "İADE",
    },
    /** The note's lines for what the portal takes in the note (its form has no code fields). */
    exemption: "KDV istisnası: {code} {name}",
    specialBase:
      "KDV özel matrahı: {code} {name}. KDV matrahı {base}, KDV'ye girmeyen tutar {outside}.",
    withholding: "KDV tevkifatı: {code} {name} ({share})",
  },
  errors: {
    INVALID_INPUT: "Girilen bilgilerde düzeltilecek alanlar var.",
    NOT_FOUND: "Belge bulunamadı.",
    LINE_NOT_FOUND: "Belge satırı bulunamadı.",
    TYPE_UNKNOWN: "Belge türü tanınmıyor: {type}.",
    NOT_DRAFT: "Yalnız taslak belge değiştirilebilir; bu belge {status}.",
    NOT_FINAL: "Bu işlem yalnız kesinleşmiş belgede yapılır.",
    ALREADY_CANCELLED: "Belge zaten iptal edilmiş.",
    DOCUMENT_INVALID:
      "Belge kesinleşemez: {count} sorun var. İlk sorun: {first}",
    EXEMPTION_MISSING:
      "Bu belgede {count} satır KDV'siz ve nedeni yazılmamış: “KDV istisna kodu”nu seçin.",
    EXEMPTION_INVALID: "KDV istisna kodunu listeden seçin.",
    APPROVAL_REQUIRED:
      "Bu belge onaya tabi: kesinleşmeden önce onaya gönderin.",
    NOT_PENDING: "Belge onay beklemiyor.",
    SERIES_REQUIRED:
      "Bu belge türü için bu bilgisayarda varsayılan numara serisi yok; bir seri seçin.",
    SERIES_NOT_FOUND: "Numara serisi bulunamadı.",
    SERIES_INACTIVE: "Numara serisi kullanımda değil: {prefix}.",
    SERIES_TYPE_MISMATCH: "{prefix} serisi bu belge türü için değil.",
    SERIES_OTHER_NODE:
      '{prefix} serisi başka bir bilgisayarın; numarayı o bilgisayar verir. Seriyi bu bilgisayara almak için "Seriyi devral" kullanın.',
    SERIES_PREFIX_TAKEN: "{prefix} öneki başka bir seride kullanılıyor.",
    SERIES_IN_USE:
      "{prefix} serisiyle numaralanmış belgeler var; seri silinemez, kullanımdan kaldırılabilir.",
    NODE_PREFIX_MISMATCH:
      "Bu bilgisayarın numara öneki {nodePrefix}; serinin öneki onunla başlamalı.",
    NUMBER_TAKEN: "{number} numaralı başka bir belge var.",
    SERIES_NOT_USED:
      "{type} numarasını kendi sahibi verir (makbuz: kasa modülünün makbuz numarası); bu tür için seri açılmaz.",
    NUMBER_REQUIRED:
      "Bu belgenin numarası sahibinden gelir (makbuz: kasa modülünün makbuz numarası); kesinleştirirken numarayı verin.",
    NUMBER_FROM_SERIES:
      "Bu belge türünün numarasını seri verir; kesinleştirirken numara yazılamaz.",
    SERIES_FULL:
      "{prefix} serisinde {year} yılı için numara kalmadı (999.999.999).",
    LEDGER_MISSING: "Bu belge cariye işler; cari modülü bağlı değil.",
    ACCOUNT_NOT_FOUND: "Cari bulunamadı; silinmiş olabilir.",
    CURRENCY_MISMATCH:
      "Belgenin para birimi ({currency}) carinin para birimiyle ({accountCurrency}) aynı olmalı ya da cari TL olmalı.",
    ITEM_NOT_FOUND: "Kalem bulunamadı: {item}.",
    CONVERSION_NOT_ALLOWED:
      "{source} belgesi {target} belgesine dönüştürülemez.",
    SOURCE_NOT_FINAL:
      "Kaynak belge kesinleşmemiş ya da iptal edilmiş; satırı aktarılamaz.",
    SOURCE_CLOSED:
      "{document} elle kapatılmış; satırları aktarılamaz. Aktarmak için önce belgeyi yeniden açın.",
    QUOTE_NOT_CURRENT:
      "{document} teklifi artık geçerli değil ({outcome}); ondan belge düzenlenemez.",
    SOURCE_MIXED:
      "Aktarılan belgelerin carisi aynı olmalı; para birimi ve fiyatların KDV dahil ya da hariç oluşu da aktarıldıkları belgedeki gibi olmalı.",
    NOTHING_REMAINING: "Kaynak belgelerde aktarılacak miktar kalmadı.",
    NOTHING_TO_RETURN: "Bu faturanın iadesi zaten kesilmiş.",
    MORE_THAN_ORDERED:
      "{line}. satırda siparişten kalan {remaining}, siz {quantity} yazdınız. Fazlası da alınsın mı?",
    QUANTITY_EXCEEDS_REMAINING:
      "{line}. satırın miktarı kaynak satırda kalan miktarı aşıyor (kalan {remaining}).",
    HAS_SUCCESSORS:
      "Bu belgeden düzenlenmiş kesin belgeler var; önce onları iptal edin.",
    NOT_REVISABLE: "Bu belge türünün sürümü olmaz.",
    REVISION_CLOSED:
      "Sonuçlanmış ya da yeni sürümü olan teklifin sürümü açılamaz.",
    REVISION_EXISTS: "Bu teklifin açık bir taslak sürümü zaten var.",
    NOT_CLOSABLE: "Bu belge elle kapatılamaz.",
    NOT_CLOSED: "Belge elle kapatılmamış.",
    OUTCOME_NOT_ALLOWED: "Yalnız kesinleşmiş ve açık teklif sonuçlandırılır.",
    OUTCOME_IN_USE:
      "Bu tekliften {document} düzenlenmiş; önce onu iptal edin, sonra kararı geri alın.",
    LINK_SELF: "Bir belge kendisine bağlanamaz.",
    ALREADY_REJECTED: "Belge alıcı tarafından reddedilmiş.",
    REJECT_NOT_ALLOWED: "Yalnız fatura ve iade faturası reddedilir.",
    REASON_REQUIRED: "Bir gerekçe yazın.",
    DOCUMENT_HELD:
      "Taslak bekletiliyor ({reason}); kesinleştirmek için önce bekletmeyi kaldırın.",
    NEEDS_FIX:
      "Taslak hazırlayana düzeltmeye geri gönderilmiş; kesinleştirmek için önce düzeltip kaydedin.",
    OPTION_REQUIRED: "Teklifin seçenekleri var; işlem için bir seçenek seçin.",
    OPTION_UNKNOWN: "Teklifte böyle bir seçenek yok: {option}.",
    UNDELIVERED_NOT_ALLOWED:
      "Teslim edilmeyen miktar yalnız kesinleşmiş irsaliyeye yazılır.",
    VEHICLE_NOT_FOUND: "Araç bulunamadı.",
    VEHICLE_PLATE_TAKEN: "{plate} plakalı başka bir araç var.",
    DRIVER_NOT_FOUND: "Şoför bulunamadı.",
    DRIVER_TCKN_TAKEN: "Bu T.C. kimlik numarasıyla başka bir şoför var.",
    E_INVOICE_INVALID:
      "Fatura e-belge dosyası olarak kaydedilemez: {count} sorun var. İlk sorun: {first}",
    RECEIVED_INVOICE_FILE:
      "Bu dosya bir e-Fatura ya da e-Arşiv fatura XML dosyası değil. Entegratörünüzden faturanın XML dosyasını indirip onu seçin.",
    E_DOCUMENT_NOT_ALLOWED:
      "e-Belge bilgisi yalnız satış faturasına ve satış iade faturasına yazılır.",
    DISPATCH_NUMBER_NOT_ALLOWED:
      "İrsaliye numarası yalnız mal çıkışı yapan sevk belgesine yazılır.",
    DELIVERY_DATE_NOT_ALLOWED: "Teslim tarihi yalnız siparişte değişir.",
    DISCOUNT_NOT_ALLOWED:
      "İskonto yalnız onaylanmış ve açık siparişte değişir; bu belge {status}.",
    DISCOUNT_ORDER_ONLY:
      "Kesinleşmiş belgenin iskontosu değişmez; yalnız siparişte değişir.",
    DISCOUNT_ORDER_INVOICED:
      "Bu siparişten {number} numaralı fatura kesilmiş; iskontoyu değiştirmek için önce faturayı iptal edin.",
    DISCOUNT_TOO_LARGE: "İskonto siparişin tutarını ({limit}) aşamaz.",
    NOT_SALES_INVOICE:
      "Bu işlem yalnız satış faturasında ve satış iade faturasında yapılır.",
    RECORD_NOT_CREATED:
      "Yeni belge bu listeden açılmaz; belgeyi düzenleyen işlemi kullanın.",
    SERIES_TYPE_FIXED:
      "Serinin belge türü sonradan değişmez; bu tür için yeni bir seri ekleyin.",
    E_INVOICE_OFF: "Bu programda e-Fatura ve e-Arşiv işlemleri kapalı.",
  },
  /** The names of the series `createSalesInvoices` opens. */
  series: {
    eArchive: "Satış faturası",
    eInvoice: "e-Fatura",
  },
  print: {
    /** The lines' total of a document whose prices include VAT: that row is without it. */
    linesWithoutVat: "{label} (KDV hariç)",
    /** The lines' own discounts, in a document that has a discount of its own too. */
    lineDiscounts: "Satır iskontoları",
    /** The discount of the document the lines come from, beside one of the document's own. */
    carriedDiscount: {
      quote: "Tekliften gelen iskonto",
      proforma: "Proformadan gelen iskonto",
      order: "Siparişten gelen iskonto",
      dispatch: "İrsaliyeden gelen iskonto",
      invoice: "Faturadan gelen iskonto",
      other: "Önceki belgelerden gelen iskonto",
    },
    /** The subtitle under the document's name: its number. */
    number: "No: {number}",
    /** Stamped on a document that is not final yet, or cancelled. */
    draft: "TASLAK",
    cancelled: "İPTAL EDİLDİ",
    /**
     * What a printout is called where the record's own name would mislead: the program's dispatch
     * is neither an e-İrsaliye nor the authorised printer's form.
     */
    titles: {
      sales_dispatch: "Sevk fişi",
      purchase_dispatch: "Mal kabul fişi",
    },
    /** The headings and words of the printed layouts. */
    labels: {
      party: "Sayın",
      supplier: "Tedarikçi",
      taxNumber: "Vergi dairesi / no",
      address: "Adres",
      date: "Tarih",
      dueDate: "Vade",
      validUntil: "Geçerlilik",
      deliveryDate: "Teslim tarihi",
      revision: "Sürüm",
      rate: "Kur",
      code: "Kod",
      description: "Açıklama",
      quantity: "Miktar",
      unitPrice: "Birim fiyat",
      discount: "İskonto",
      vatRate: "KDV",
      amount: "Tutar",
      excluded: "Hariç",
      phone: "Telefon",
      /** What the document is for, in the program's words. */
      purpose: "Ne için",
      lot: "Lot",
      serial: "Seri",
      lineTotal: "Mal / hizmet toplamı",
      discountTotal: "İskonto",
      grandTotal: "Genel toplam",
      payable: "Ödenecek tutar",
      inBase: "TL karşılığı",
      inWords: "Yalnız",
      payment: "Ödeme",
      deliveryTerms: "Teslim şartı",
      options: "Seçenekler",
      plate: "Plaka",
      driver: "Sürücü",
      carrier: "Taşıyıcı",
      shippedAt: "Fiili sevk",
      total: "Toplam",
      deliveredBy: "Teslim eden",
      receivedBy: "Teslim alan",
      eDocument: "e-Belge",
      notEDocument:
        "Bu belge e-Fatura ya da e-Arşiv fatura değildir; onların yerine geçmez.",
      dispatchNote: "İrsaliye",
      notDispatchNote:
        "Bu belge e-İrsaliye ya da matbu sevk irsaliyesi değildir; onların yerine geçmez.",
      eDispatchNumber: "e-İrsaliye no",
      dispatchFormNumber: "Matbu irsaliye no",
      supplierDispatchNumber: "Tedarikçinin irsaliye no'su",
      eDocumentNumber: "e-Belge no",
      eDocumentUuid: "ETTN",
    },
    /** The breakdown's rows by kind. */
    taxes: {
      kdv: "KDV",
      otv: "ÖTV",
      diger: "Diğer vergi",
      tevkifat: "KDV tevkifatı",
      stopaj: "Gelir vergisi stopajı",
    },
    /** The VAT row of lines with a special base (özel matrah), before its rate. */
    specialBase:
      "KDV (özel matrah {base}, KDV'ye girmeyen {outside}, kod {code})",
    /** GİB's unit codes as a printed page writes them; any other code is printed as it is. */
    units: {
      C62: "adet",
      KGM: "kg",
      GRM: "g",
      TNE: "ton",
      LTR: "lt",
      MTR: "m",
      MTK: "m²",
      MTQ: "m³",
      HUR: "saat",
      DAY: "gün",
      MON: "ay",
      ANN: "yıl",
      BX: "kutu",
      PA: "paket",
      SET: "set",
      PR: "çift",
    } as Readonly<Record<string, string>>,
  },
  editor: {
    /** The grid's columns. */
    description: "Açıklama",
    quantity: "Miktar",
    unit: "Birim",
    unitPrice: "Birim fiyat",
    discount: "İskonto %",
    amount: "Tutar",
    /** A cell whose text is not a number. */
    notNumber: "Sayı girin (örnek: 12,5).",
    negative: "Eksi değer girilemez.",
    discountRange: "İskonto 0 ile 100 arasında olmalı.",
    tooLarge: "Bu sayı çok büyük.",
    /** The heading of the column with the button. */
    actions: "İşlem",
    /** Removes a line; `removeNamedLine` is its button's full name. */
    removeLine: "Sil",
    removeNamedLine: "{line}. satırı sil",
    /** The totals beside the grid. */
    lineTotal: "Mal / hizmet toplamı",
    discountTotal: "İskonto",
    grandTotal: "Genel toplam",
    payable: "Ödenecek tutar",
    payableBase: "TL karşılığı",
    issues: "Düzeltilecekler",
    noIssues: "Belge kesinleşmeye hazır.",
    /** An issue of a line: "2. satır: …". */
    lineIssue: "{line}. satır: {message}",
    submit: "Kaydet",
    saveDraft: "Taslağı kaydet",
  },
  /** The VAT at the end of a document (`VatSection`). */
  vat: {
    title: "KDV",
    rate: "Oran",
    base: "Matrah",
    amount: "KDV tutarı",
    /** A row of lines that have a special base (özel matrah). */
    specialRate: "{rate} (özel matrah)",
    cardlessRate: "Kartsız satırların KDV oranı",
    exemption: "KDV istisnası",
    exemptLines: "Hangi satırlar KDV'siz?",
    withheldLines: "Tevkifat hangi satırlarda?",
    withholding: "KDV tevkifatı",
    /** Under the withholding list's choice: "KDV'nin 9/10 kadarını alıcı öder". */
    share: "KDV'nin {numerator}/{denominator} kadarını alıcı öder",
    none: "Yok",
    /** The lines do not say the same. */
    mixed: "Satırlara göre",
    clear: "Kaldır",
    search: "Kod ya da ad",
    notFound: "Bu aramayla kayıt yok.",
    /** Beside a corrected amount: what the lines come to. */
    calculated: "Hesaplanan {amount}",
    /** Opens the exemption and the withholding. */
    reasons: "İstisna ya da tevkifat",
    doubtTitle: "KDV tutarı farklı",
    doubt: "Hesaplanan {calculated}, siz {typed} yazdınız. Doğru mu?",
    doubtConfirm: "Doğru, kaydet",
    doubtLines: "Hangi ürünlerin oranı farklı?",
    doubtRate: "Faturadaki oranı",
    doubtResult: "Bu oranla hesaplanan {calculated}, faturada {typed}.",
  },
  validation: {
    vatCorrection:
      "KDV tutarı yalnız satıcının kestiği belgede düzeltilir; bu belgede hesaplanan geçerlidir.",
    required: "Bu alanı doldurun.",
    date: "Tarihi GG.AA.YYYY biçiminde girin.",
    time: "Saati SS:DD biçiminde girin.",
    currency: "Para birimi tanınmıyor.",
    prefix: "Seri öneki 3 büyük harf ya da rakam olmalı (örnek: ABC).",
    tooManyDiscounts: "Bir satıra en fazla 3 iskonto oranı girilir.",
    recordRef: 'Kayıt türü "paket.varlık" biçiminde olmalı.',
    reason: "Bir gerekçe yazın.",
    priceBasis: "Fiyat dayanağı okunamadı.",
    serial: "Seri numaraları boş olmayan metinlerden oluşmalı.",
    plate: "Plakayı 34 ABC 123 biçiminde girin.",
    tckn: "T.C. kimlik numarası 11 haneli ve geçerli olmalı.",
    taxNumber: "VKN 10, T.C. kimlik numarası 11 haneli ve geçerli olmalı.",
    tooLong: "Bu alan çok uzun.",
    tooManyOptions: "Bir teklifte en fazla 4 seçenek olur.",
    optionKey:
      "Seçenek anahtarı harf, rakam, _ ya da - olmalı (en fazla 20) ve teklifte bir kez geçmeli.",
    optionOnlyQuote: "Seçenek yalnız teklifte olur.",
    excludedOnlyOffer: "Hariç satır yalnız teklif ve proformada olur.",
    inclusion: 'Satır "included" (dahil) ya da "excluded" (hariç) olmalı.',
    holdReason: "Bekletme nedeni tanınmıyor.",
    issues: "Düzeltilecek en az bir alan yazın.",
    quantity: "Miktar sıfırdan büyük olmalı.",
    eDocumentNumber:
      "e-Belge numarası ABC2026000000001 biçiminde 16 karakter olmalı.",
    formNumber: "Numara en çok 40 karakter olabilir.",
    eDocumentUuid:
      "ETTN 8-4-4-4-12 biçiminde 36 karakter olmalı (F47AC10B-58CC-4372-A567-0E02B2C3D479 gibi).",
  },
};

/** The package's sentences. */
type CommercialDocumentTexts = typeof COMMERCIAL_DOCUMENT_TEXTS;

/** A program's words over some of the sentences: any group, any sentence. */
type CommercialDocumentTextOverrides = {
  readonly [Group in Exclude<keyof CommercialDocumentTexts, "print">]?: Partial<
    CommercialDocumentTexts[Group]
  >;
} & {
  readonly print?: Partial<
    Omit<CommercialDocumentTexts["print"], "taxes" | "units">
  > & {
    readonly taxes?: Partial<CommercialDocumentTexts["print"]["taxes"]>;
    readonly units?: Readonly<Record<string, string>>;
  };
};

/**
 * The package's sentences with a program's words over them (`@handijitcom/app-kit`'s
 * `mergeTexts`, group by group). The type names and the printed unit names also take keys the
 * defaults lack: a sector package's document type, a unit code of its own.
 */
const mergeCommercialDocumentTexts = (
  overrides: CommercialDocumentTextOverrides = {}
): CommercialDocumentTexts => {
  const merged = mergeTexts(COMMERCIAL_DOCUMENT_TEXTS, overrides);
  return {
    ...merged,
    types: {
      ...COMMERCIAL_DOCUMENT_TEXTS.types,
      ...(overrides.types as Readonly<Record<string, string>> | undefined),
    },
    print: {
      ...merged.print,
      units: {
        ...COMMERCIAL_DOCUMENT_TEXTS.print.units,
        ...overrides.print?.units,
      },
    },
  };
};

export { COMMERCIAL_DOCUMENT_TEXTS, mergeCommercialDocumentTexts };
export type { CommercialDocumentTextOverrides, CommercialDocumentTexts };
