# Сборка и выпуск LearnHarness RU для Windows

Поставку для Windows x64 собираем на Windows с Node.js 26. Установщик NSIS работает в один клик, устанавливает приложение для текущего пользователя и открывает его после установки. Сборка выпускается без подписи, поэтому Windows может показать предупреждение SmartScreen о неизвестном издателе.

## Сборка из исходников

Запустите команды из корня репозитория в PowerShell.

```powershell
npm.cmd ci
npm.cmd run plugins:setup
npm.cmd run build
node scripts/smoke-provider-runtime.mjs
node scripts/build-server.mjs
node scripts/smoke-server.mjs --electron --isolated
npx.cmd --no-install electron-builder --win --x64 --publish never
```

Установщик появится в `dist/LearnHarness-RU-<версия>-x64-setup.exe`, а распакованный вариант для проверки — в `dist/win-unpacked/LearnHarness-RU.exe`. Next.js подбирает нативные зависимости под систему сборки, поэтому здесь нужен запуск команд на Windows. Для упаковки используются [electron-builder.yml](../electron-builder.yml) и исходники под AGPL-3.0. Текст лицензии устанавливается в `resources/licenses/AGPL-3.0.txt`.

## Проверки

[Windows workflow](../.github/workflows/release-ru-windows.yml) запускает целевые тесты локализации, настройки, обучения и нативных средств отображения. Затем тот же `.exe` устанавливается в отдельный каталог одноразового Windows runner. Проверка [первого запуска](../scripts/smoke-ru-desktop.mjs) открывает мастер настройки и проверяет русский язык диктовки в чистом профиле. Для установщика формируется `SHA256SUMS.txt`.

Для проверки первого запуска откройте установщик в чистой учётной записи Windows или тестовой виртуальной машине с английским системным языком. Проверьте русский текст в установщике, на первом экране приложения, в боковой панели, в окне урока и в меню окна (клавиша Alt). В настройках «Провайдеры → Диктовка» должен быть выбран русский. Для фактического распознавания речи нужен собственный [ключ Deepgram](getting-started.md#dictation).

Контрольную сумму скачанного установщика можно сверить командой PowerShell.

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath 'LearnHarness-RU-x64-setup.exe'
```

## GitHub Releases

1. Запустите **LearnHarness RU — Windows x64** вручную во вкладке Actions. При пустом `release_tag` файлы доступны в артефакте `learnharness-ru-windows-x64`.
2. Для черновика релиза создайте тег `v<версия из package.json>` на выбранной ревизии и укажите его в `release_tag` при запуске workflow. Workflow сверит ревизию, запустит проверки и при успехе добавит `.exe` и `SHA256SUMS.txt` к новому черновику релиза.
3. Перед публикацией проверьте файлы, ссылку на полные исходники по этому тегу и [лицензию](../LICENSE). Публикация черновика выполняется вручную во вкладке Releases. Во всех выпусках файл называется `LearnHarness-RU-x64-setup.exe`, чтобы кнопка скачивания в README всегда вела на актуальную сборку.

В текущей упаковке автообновления отключены. Новую версию можно установить поверх предыдущей сборки LearnHarness RU обычным установщиком из релиза.
