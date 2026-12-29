# 本地构建与测试

以下命令在解压后的源码根目录执行，示例使用 Bash。开发时可直接用 Android Studio 打开 `android`，请先安装前端依赖，并确保 Gradle 进程的 PATH 中可以找到 Node、npm 和 Python。

## 环境

- JDK 17，设置 `JAVA_HOME`。
- Android SDK Platform 36、Build Tools 35.0.0、Platform Tools。设置 `ANDROID_HOME` 并把 `$ANDROID_HOME/platform-tools` 加入 PATH，或在 `android/local.properties` 中设置本机的 `sdk.dir`。
- Node.js 20 或更新版本和 npm。本次构建使用 Node 26.14.0 与 npm 11.21.3。
- 可执行的 CPython 3.12，需含标准库和 venv。构建脚本默认用 `python3.12`，可通过 `-Pchaquopy.buildPython=/实际路径/python3.12` 指定。
- Gradle 8.11.1 的 Wrapper 已随源码附上。使用 Android Gradle Plugin 8.10.1 和 Chaquopy 17.0.0。APK 内嵌 CPython 3.12，运行手机无需预装 Python。

第一次构建会从 Gradle、Google Maven、Maven Central、插件仓库、JitPack、npm 与 Python 软件源获取依赖。已包含 OCR 数据、词典、前端资源源码、锁文件和第三方声明。构建和运行都无需启动 Trove 服务器。

## 调试包

```bash
(cd frontend && npm ci --ignore-scripts --no-audit --no-fund)
(cd android && ./gradlew :app:assembleDebug :app:lintDebug)
```

Gradle 的 `buildWeb` 运行 TypeScript 检查和 Vite 构建。若解压工具丢失可执行权限，可先运行 `chmod +x android/gradlew`。输出位于 `android/app/build/outputs/apk/debug/app-debug.apk`。

## 正式包

发布者需自行管理签名。设置以下 4 个环境变量后执行构建。请从私密的本机环境或密钥管理工具注入凭据，勿写入仓库、日志或公开的构建配置。

| 变量 | 内容 |
| --- | --- |
| `LGJ_KEYSTORE` | 签名文件绝对路径 |
| `LGJ_KEY_ALIAS` | 签名别名 |
| `LGJ_STORE_PASSWORD` | 密钥库密码 |
| `LGJ_KEY_PASSWORD` | 私钥密码 |

```bash
export SOURCE_DATE_EPOCH=1797897600
(cd android && ./gradlew :app:assembleRelease :app:lintRelease)
APK=android/app/build/outputs/apk/release/app-release.apk
"$ANDROID_HOME/build-tools/35.0.0/apksigner" verify --verbose --print-certs "$APK"
"$ANDROID_HOME/build-tools/35.0.0/zipalign" -c -P 16 4 "$APK"
```

`SOURCE_DATE_EPOCH` 让 CPython 使用基于内容的字节码缓存头，便于比较独立构建的文件。构建工具还会写入可变的签名块元数据，整包哈希可能不同。

未设置 `LGJ_KEYSTORE` 时会生成 `app-release-unsigned.apk`，可通过 Android Studio 的签名流程签署。源码包不含任何私钥。覆盖安装需保留包名、使用同一签名并正确增加版本号。签名不同时，请先用旧应用导出备份。直接卸载会丢失本机收藏。

## 核心回归

```bash
python3.12 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt
PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=backend .venv/bin/python -m unittest discover -s backend/tests -v
(cd frontend && npm run check)
```

测试中的公众号和小红书页面为合成样例，回归测试无需访问实际平台。比较独立构建时请从新的解压目录开始。上面的测试命令避免在源码树内生成 `__pycache__`，以免空缓存目录被包含在 Chaquopy 的应用资源包中。

## Android 与界面测试

使用单独的空白 64 位模拟器，确保 adb 指向正确的设备。正式包和调试包的签名不同，请在测试机上操作。以下 Android 测试使用独立的临时资料库，兼容接口使用测试专用的本机模拟响应。

```bash
export EMULATOR_SERIAL=emulator-5554
export ADB_PORT=5037
(cd android && ./gradlew :app:assembleDebug :app:assembleDebugAndroidTest)
adb -P "$ADB_PORT" -s "$EMULATOR_SERIAL" install -r android/app/build/outputs/apk/debug/app-debug.apk
adb -P "$ADB_PORT" -s "$EMULATOR_SERIAL" install -r android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb -P "$ADB_PORT" -s "$EMULATOR_SERIAL" shell am instrument -w cn.lingganji.mobile.test/androidx.test.runner.AndroidJUnitRunner
adb -P "$ADB_PORT" -s "$EMULATOR_SERIAL" shell am start -W -n cn.lingganji.mobile/.MainActivity
(cd frontend && npm test)
```

### 正文配图回归

核心测试使用合成的公众号文章，逐段检查 11 组「段落、图片、图注」，并覆盖重复配图、下载失败、原有附件、旧版重读与离线恢复。Android 测试检查浏览器提取时的顺序、懒加载图片和正文外的轮播图。

手动复核时，选一篇有权保存、含多个配图和图注的文章。记录每张图的前后文字，分别用自动读取和「浏览器辅助收藏」保存。打开阅读页，检查配图没有在页首重复显示，点文中任一张图，确认放大后的前后顺序。断开网络并重启应用后再检查一遍。可在测试副本中移动「〔配图 1〕」标记或移除某张图，确认其他图仍对应原来的段落。

验证升级时，在专用设备上用旧版保存同一篇文章并导出备份。使用相同签名覆盖安装新版，打开原收藏，点「⋯ → 重新读取原文 → 重新读取」。重新导出备份，比较两份 `library.json` 中的记录 ID、星标、手动标签和想法。正文中的每个本机图片引用都应指向该条目的附件，且能在备份的 `media/` 目录中找到。

### 浏览器辅助收藏回归

上面的仪器测试会在禁用联网的 WebView 中执行随 APK 打包的 `browser-capture.js`，使用合成页面覆盖正文、验证页、图片轮播和本地 JPEG 存储。界面测试覆盖链接收藏的辅助入口和应用内离线开关。

实网检查可使用自己有权访问的 HTTPS 文章。建议在专用模拟器先保存链接，加上星标、手动标签和想法。自动读取失败或只有预览时，打开该收藏并点「浏览器辅助收藏」。如果已读到原文，可从「⋯」进入。按网站提示验证后，先关闭一次，检查原文未变。再打开网页，展开全文，点「保存正文和图片」。对照正文首尾、图片数量和作者，确认没有混入评论、头像和登录表单。开启飞行模式并关闭 Wi-Fi，强制停止应用后重开，检查正文、配图和手动字段是否保留。

另有一项飞行模式回归，用于验证没有网络时，手机本机的兼容接口仍能处理随笔。使用没有任何收藏和模型配置的专用模拟器。打开系统飞行模式、关闭 Wi-Fi，保持灵感迹内的离线开关关闭。在调试应用首页执行下列命令。

```bash
(cd frontend && node tests/loopback.mjs)
```

测试通过临时的 `adb reverse` 映射发回预设回答，结束时关闭测试接口并移除自己的映射。模拟响应只能验证请求格式、队列、写入、展示和引用。实际模型的输出质量与调用费用由所选服务决定。两套测试都不随正式 APK 分发。

## 更新词典和许可

- `backend/app/words.tsv.gz` 来自 jieba 0.42.1 的词频与 IDF 数据，生成脚本会核对输入压缩包的校验值。需要更新时运行 `python3.12 tools/build_lexicon.py /path/to/jieba-0.42.1.tar.gz`。
- `android/app/src/main/assets/ocr` 里的 `eng` 和 `chi_sim` 来自 [tessdata_fast 的固定版本](https://github.com/tesseract-ocr/tessdata_fast/tree/87416418657359cb625c412a48b6e1d6d41c29bd)。字体 `title.woff2` 为 Noto Serif CJK SC Bold 子集。各自的说明在 [第三方声明](THIRD_PARTY.txt) 中。
- 依赖变化后，在前端已完成 `npm ci` 的前提下运行下列命令，复核依赖版本及所适用的许可，再重新打包。

```bash
(cd android && ./gradlew :app:runtimeInventory :app:installReleasePythonRequirements)
python3.12 tools/notices.py
```
