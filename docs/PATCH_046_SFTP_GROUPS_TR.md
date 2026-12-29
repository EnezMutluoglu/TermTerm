# 0.4.6 SFTP ve grup düzeltmeleri

SFTP panellerindeki **Dosya yükle…** düğmesi yerel dosyaları seçip açık uzak dizine yükler. Windows panel sürüklemesi, dosya yolu yapıştırma ve kopyalama işlemleri aynı aktarım yolunu kullanır. Aynı hedefe tekrarlanan yükleme isteği etkin aktarımı çoğaltmaz.

Var olan dosyalar için dosya başına **Dosyayı değiştir**, **Dosyayı atla** veya **Aktarımı iptal et** seçilir. Onaydan sonra hedef değişirse aktarım durur; bağlantı veya dizin değişince eski onay kullanılamaz. Dizinler korunur, sembolik bağlantılar hedef dosya gibi değiştirilmez. Dış düzenleyicide açılan uzak dosya değişmişse ayrıca açık onay gerekir.

Gruplar **Kök dizin** seçeneğiyle köke taşınabilir veya düzenlenebilir. Grubun alt kayıtları ilişkilerini korur; kendi alt grubu üst grup olarak seçilemez. Sunucuların **Grup yok** seçeneği korunur.

Windows ve Linux masaüstü paketleri 0.4.6 sürümünü kullanır. Team hizmeti, uyumluluk kataloğu ve veritabanı şeması değişmez. Windows yükleyicisi ve Linux AppImage mevcut imzalı stable güncelleme kanalını kullanır. DEB paketleri ve yönetici tarafından kurulan AppImage/broker eşleştirmesi elle güncellenir; yalnız dosyayı indirmek ayrıcalıklı hizmeti değiştirmez.

Doğrulama kapsamı ve kesin paket özetleri yayın paketindeki `VALIDATION_0.4.6.md` ve kabul makbuzundadır. SFTP yerel testi ayrı geliştirme kimliği ve geçici OpenSSH ortamıyla yapılır; paketlenmiş üretim uygulamasının yerel çalıştırması olarak sunulmaz. Kurulu stable uygulama ve kullanıcı kasaları geliştirme testlerinde kullanılmaz. macOS, fiziksel dokunmatik ekran, gerçek UNC paylaşımı, donanım anahtarları ve üretim sunucusu kimlik doğrulaması bu sürümün doğrulanmış kapsamına dahil değildir.
