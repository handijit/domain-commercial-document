# GİB's UBL-TR files (test fixtures)

The official files the e-invoice tests validate against, copied unchanged from GİB's e-Belge site
(ebelge.gib.gov.tr), downloaded on 2026-12-19. They are test inputs only; the package does not
ship them.

| Folder                                                                                         | What                                                                                                                            | Source                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `xsdrt/maindoc/UBL-Invoice-2.1.xsd`, `xsdrt/common/*.xsd`                                      | GİB's UBL-TR 1.2.1 schema set (UBL 2.1 with GİB's required elements)                                                            | `https://ebelge.gib.gov.tr/dosyalar/kilavuzlar/UBL-TR1.2.1_Paketi.zip`, SHA-256 `cb583941b8a8a239c59902c6bc455c0f75d48f2bb81d7d3fbe1ae827f981f7db`; files dated 2017-04-11 to 2017-06-12 in the archive |
| `schematron/UBL-TR_Main_Schematron.xml`, `UBL-TR_Common_Schematron.xml`, `UBL-TR_Codelist.xml` | The e-Fatura package's schematron and code lists (history entry 20260701, files dated 2026-08-21)                               | `https://ebelge.gib.gov.tr/dosyalar/kilavuzlar/e-FaturaPaketi%20(29).zip`, SHA-256 `12901476cd424fd65c779a4fb44cee798f9921ce55b003f8a076c936ddf8b583`                                                   |
| `samples/*.xml`                                                                                | GİB's sample invoices from the UBL-TR 1.2.1 package (`xml/`); `YTB_Satis_EArsiv.xml` is `YTB_Satıs_EArşiv.xml` renamed to ASCII | the UBL-TR 1.2.1 package above                                                                                                                                                                          |

GİB's notes in the e-Fatura package (`schematron/Açıklamalar.txt`): an application that writes
e-Arşiv invoices runs the schematron with the parameter `type` set to `earchive`, which allows
only the `EARSIVFATURA` profile; otherwise it runs as GİB's e-Fatura centre does.

`../e-invoice/earsiv-sale.xml` is this package's own output for the test of the same name: the
exact bytes an e-Arşiv invoice is written as.
