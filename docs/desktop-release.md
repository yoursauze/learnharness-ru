# Сборка и выпуск LearnHarness RU

Пакеты собираются с Node.js 26 на целевой платформе. Windows x64 получает установщик NSIS, Linux x64 — AppImage и `.deb`, macOS на Apple Silicon — образ `.dmg`. Next.js подбирает нативные зависимости под систему сборки. Во всех пакетах находится текст [лицензии AGPL-3.0](../LICENSE) в каталоге ресурсов под именем `licenses/AGPL-3.0.txt`. [Настройки упаковки](../electron-builder.yml)

## Сборка из исходников

На Windows запустите команды из корня репозитория в PowerShell.

```powershell
npm.cmd ci
npm.cmd run plugins:setup
npm.cmd run build
node scripts/smoke-provider-runtime.mjs
node scripts/build-server.mjs
node scripts/smoke-server.mjs --electron --isolated
npx.cmd --no-install electron-builder --win --x64 --publish never
```

Установщик появится в `dist/LearnHarness-RU-<версия>-x64-setup.exe`, а распакованный вариант — в `dist/win-unpacked/LearnHarness-RU.exe`. Windows может показать предупреждение SmartScreen, поскольку установщик не подписан.

На Linux и macOS подготовьте приложение теми же командами из Bash.

```bash
npm ci
npm run plugins:setup
npm run build
node scripts/smoke-provider-runtime.mjs
node scripts/build-server.mjs
```

Для Linux x64 выполните `npx --no-install electron-builder --linux --x64 --publish never`. На macOS для иконки нужен Xcode 26 или новее. Тестовый пакет для Apple Silicon собирается с локальной подписью.

```bash
npx --no-install electron-builder --mac --arm64 --publish never \
  -c.mac.identity=- -c.mac.hardenedRuntime=false \
  -c.mac.notarize=false -c.mac.timestamp=none
```

## Проверки

[Workflow настольного выпуска](../.github/workflows/release-ru-windows.yml) запускает [CI](../.github/workflows/ci.yml) и собирает пакеты на трёх системах. Windows проверяет изолированный сервер Electron и устанавливает `.exe` в отдельный каталог. Linux устанавливает `.deb` и запускает AppImage. macOS подключает `.dmg` и запускает скопированное приложение. Для подписанной сборки macOS проверяются подпись и билет нотарификации приложения и образа, а также оценка Gatekeeper для приложения. [Проверка первого запуска](../scripts/smoke-ru-desktop.mjs) открывает мастер настройки и проверяет русский язык диктовки в чистом профиле.

Полный набор `npm test`, проверка типов и линтер исполняются на Windows, Linux и macOS. Команда `npm test` также работает локально в PowerShell. Тесты переименования файлов только для чтения и путей NTFS исполняются на Windows. Тесты разных регистров имени требуют файловой системы без учёта регистра. Права POSIX и сигналы групп процессов проверяются на Linux и macOS.

Для ручной проверки откройте пакет в чистой учётной записи или тестовой виртуальной машине с английским системным языком. Проверьте русский текст на первом экране, в боковой панели, в окне урока и в меню приложения. В настройках «Провайдеры → Диктовка» должен быть выбран русский. Для фактического распознавания речи нужен собственный [ключ Deepgram](getting-started.md#dictation).

Сверяйте контрольную сумму скачанного файла с `SHA256SUMS.txt` из того же релиза. На Windows можно использовать PowerShell.

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath 'LearnHarness-RU-x64-setup.exe'
```

На Linux выполните `sha256sum LearnHarness-RU-linux-x64.AppImage`, на macOS — `shasum -a 256 LearnHarness-RU-mac-arm64.dmg`. Если скачали `.deb`, подставьте его имя вместо AppImage.

## GitHub Releases

1. Запустите **LearnHarness RU — desktop packages** вручную во вкладке Actions. Для проверки ветки оставьте `release_tag` пустым. Пакеты доступны в артефактах `learnharness-ru-windows-x64`, `learnharness-ru-linux-x64` и `learnharness-ru-mac-arm64` после успешной проверки соответствующей платформы. В этом режиме пакет macOS использует локальную подпись, а черновик релиза не создаётся.
2. Для черновика создайте тег `v<версия из package.json>` на выбранной ревизии. Запустите workflow на этой ревизии и укажите тег в `release_tag`. Workflow сначала сверит исходники с тегом. Для подписи и нотарификации macOS ему нужны GitHub Actions secrets `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` и `APPLE_TEAM_ID`. [Настройка нотарификации в electron-builder](https://www.electron.build/v26/docs/notarization/#notarization-in-github-actions)
3. После успешного CI и трёх заданий упаковки workflow создаёт один черновик с четырьмя файлами и `SHA256SUMS.txt`. Проверьте состав черновика, контрольные суммы и ссылку на полные исходники по тегу. Публикация выполняется вручную во вкладке Releases.

Для выпуска Windows и Linux используйте проверенные артефакты одной ревизии из зелёного прогона без `release_tag`. Прикрепите к релизу этой ревизии Windows-установщик, AppImage, `.deb` и общий файл `SHA256SUMS.txt`. Тестовый `.dmg` доступен в Actions.

В релизе используются постоянные имена файлов `LearnHarness-RU-x64-setup.exe`, `LearnHarness-RU-linux-x64.AppImage`, `LearnHarness-RU-linux-x64.deb` и `LearnHarness-RU-mac-arm64.dmg`. При выходе новой версии скачайте свежий пакет с GitHub Releases и обновите приложение тем же способом, которым его установили.
