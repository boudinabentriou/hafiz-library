# Hafiz Online Library (`hafiz-library`)

Free static hosting for `.hfz` study books consumed by the **Hafiz** app.

- **Live Catalog URL:** `https://boudinabentriou.github.io/hafiz-library/catalog.json`

## كيف تضيف كتاباً جديداً؟ (How to add a new `.hfz` book)
1. ارفع أي ملف `.hfz` جديد داخل مجلد `books/` مباشرة من GitHub.
2. سيقوم GitHub Action (`update-catalog.yml`) تلقائياً بقراءة `manifest.json` وتحديث `catalog.json` خلال ثوانٍ ليظهر الكتاب في التطبيق لدى جميع المستخدمين!
