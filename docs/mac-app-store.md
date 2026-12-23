# Clay Mac App Store

商店版保留 `com.clay.editor` 作为 Bundle ID。它用 Electron 的 Mac App Store 运行时构建为仅支持 Apple 芯片、需要 macOS 13 或更高版本的应用，Intel Mac 无法从商店安装。苹果要求曾支持 Intel 的应用改为仅支持 Apple 芯片时，最低系统版本至少为 macOS 13；更新由 App Store 提供。打开 HTML 或另存到新位置时，商店版请求访问文件所在的文件夹，以便读取相对路径资源、保存文件并在重启后恢复工作区。

## 签名和测试

1. 在 Apple Developer 注册 macOS 的显式 App ID `com.clay.editor`，并在 App Store Connect 用这个 Bundle ID 创建 macOS 应用记录。
2. 准备用于本机验证的 **macOS Development** 描述文件，选择本机的 Apple Development 证书和已登记的 Mac。Xcode 管理的团队通配描述文件也可用于开发测试。
3. 送审包可使用 Apple 的云管理分发证书，通过 Xcode 自动签名并导出。使用下面的 `dist:mas` 时，则需将 **Apple Distribution** 和 **Mac Installer Distribution** 证书及其私钥安装到打包 Mac，并准备对应的 **Mac App Store Connect** 描述文件。

使用开发签名的应用作为 Xcode 云签名归档的输入时，必须先在归档副本中清除文件扩展属性，再由 Xcode 重新签名。否则 Electron 资源文件可能保留开发证书的独立签名：本机深度验签和上传前校验可能通过，苹果处理构建时仍会以 90284 拒绝。导出选项还应设置 `manageAppVersionAndBuildNumber` 为 `false`，并在导出包中确认版本号及构建号均非空。导出后应检查资源文件不再带开发证书签名，并以苹果处理结果为准。

在 `app/` 运行相应命令。描述文件可以放在项目外。

```sh
npm run dist:mas:unsigned
CLAY_MAS_PROFILE=/path/to/development.provisionprofile npm run dist:mas-dev
CLAY_MAS_PROFILE=/path/to/distribution.provisionprofile npm run dist:mas
```

上传前用 `CLAY_MAS_BUILD_NUMBER` 设置构建号，它必须大于之前上传过的所有构建号。0.1.4 用了 `4`，0.1.5 用 `5`，0.2.0 用 `6`，0.2.1 用 `7`，之后每次上传递增。

无签名构建用于核对 arm64 二进制、只含中英文语言目录和包内容。用 `dist:mas-dev` 生成可在已登记 Mac 上安装的测试版，验证 HTML 打开和拖入、同目录 CSS 与图片、原地保存、另存为、PDF 导出，以及退出后恢复最近文件和工作区。也要验证取消或拒绝文件夹授权时仍保留编辑内容。正式命令在 `app/dist/mas/` 生成签名的 `.pkg`，可以用 Transporter 上传到 App Store Connect。

## 商店资料

| 字段 | 简体中文 | English（U.S. 与 U.K. 相同） |
| --- | --- | --- |
| 名称 | Clay - HTML 可视化编辑器 | Clay: Visual HTML Editor |
| 副标题 | AI 生成的网页，直接点着改 | Edit AI-Made Pages Directly |
| 推广文本 | AI 写好的网页想改一处，不用再跟它反复对话，也不用打开复杂的软件。用 Clay 打开 HTML，点哪改哪，改完就能用。 | Stop re-prompting AI or opening complex tools to fix one line. Open the HTML in Clay, click what you want to change, and you're done. |
| 关键词 | `所见即所得,网站,网页设计,网页制作,落地页,建站,前端,css,svg,tailwind,预览,排版,原型,响应式,手机适配,修改,改字,pdf,本地,离线,代码,架构图,html编辑器,网页编辑器` | `wysiwyg,web,website,landing,css,svg,tailwind,layout,responsive,preview,mockup,prototype,pdf,offline` |

描述（简体中文）：

```text
AI 几秒就能写好一页 HTML。可想改一句文案、换个颜色、挪一下位置，往往又得重新跟它对话，祈祷别的地方别被改乱，或者打开复杂的设计和开发软件。

Clay 让你直接打开这份 HTML，所见即所得：点中哪里改哪里，改完保存就能用。原有的结构、样式和脚本都会保留。

• 双击改文字，双击替换图片
• 新增文字、复制卡片、删除元素、拖动调整顺序
• 调整字号、颜色、间距、圆角等样式，一键应用到同款元素
• 直接修改内联 SVG 图表里的文字、颜色和位置
• 切换电脑、平板、手机视图，检查排版
• 撤销重做、跳回历史步骤，多个页面分标签编辑
• 保存为 HTML，或导出 PDF 交给别人

打开本地 HTML 文件或粘贴代码即可开始。本地运行，无需账号，不上传你的文件。
```

Description (English):

```text
AI can write a full HTML page in seconds. But changing one headline, a color, or a section's position usually means prompting again and hoping nothing else breaks, or opening complex design and developer tools.

Clay opens that HTML as an editable canvas. What you see is what you get: click what you want to change, edit it, and save. The original structure, styles, and scripts are preserved.

• Double-click to edit text or replace images
• Add text, duplicate cards, delete elements, and drag to reorder
• Adjust font size, colors, spacing, and corners, then apply the style to matching elements
• Edit the text, colors, and position of elements in inline SVG diagrams
• Check layouts at desktop, tablet, and phone widths
• Undo, redo, jump back in history, and edit several pages in tabs
• Save as HTML or export a PDF to share

Open a local HTML file or paste code to start. Clay runs locally, needs no account, and never uploads your files.
```

- 推广文本不参与搜索，可以随时修改、不需要提交新版本；名称、副标题、关键词和描述随下一个版本提交生效。当前上线版本的中文名称和副标题是「Clay」「可视化编辑 HTML」，英文名称是「Clay HTML Editor」。English (U.K.) 本地化照抄 U.S.，用于中国区的英文检索。
- 关键词用英文逗号分隔、不加空格，不重复名称、副标题和分类里的词，英文最重要的词放最前。不写其他产品名，也不写 Clay 没有的功能，如模板、海报、建站工具。
- 分类用 Developer Tools。联系邮箱为 clay@aveera.site（隐私政策和 App 内「设置 › 关于 › 联系我们」均用它）。App Store Connect 的「技术支持网址」必须是网页，不能填邮箱；仓库闭源前需换成一个写有该邮箱的公开页面。
- 商店版的「Clay → 隐私政策」打开内置政策。App Store Connect 的隐私政策地址使用已发布的[Clay Privacy Policy](https://gist.github.com/EasonYan7/9115739953cbbb296c603f661555f40b)。
- 截图用 [app-store-20261210](marketing/app-store-20261210/)：中英文各 10 张 2880 × 1800（第 2 张为 0.2.0 新增的 AI 修改），按文件名顺序上传到对应本地化；English (U.K.) 用英文版。在 Mac 上从 `app/` 运行 `./node_modules/.bin/electron ../scripts/marketing-assets/build-app-store.js` 可按当前界面重新生成；缺少 `scripts/readme-assets/audit-features.js` 时加 `--reuse ../docs/marketing/app-store-20261203`，第 6–8 张沿用上一版。Linux 缺少系统字体，生成的截图与 Mac 不一致。审核可以直接打开内置示例，也可以用自带的 HTML 文件验证编辑、保存和 PDF 导出。应用无需登录。

## 第三方内容核查

- 内置 GrapesJS 脚本和样式与 npm 的 0.22.12 发布文件逐字节一致，其许可为 BSD-3-Clause；内置 Tailwind Play 脚本与核查时官方 CDN 文件逐字节一致，脚本中标识的版本为 3.4.17，Tailwind CSS 的许可为 MIT。
- 已在应用资源中补充上述项目及已核对的 GrapesJS 运行依赖的许可文本，并补充 Tailwind 文件内明确标识的 fill-range、is-number 和 to-regex-range 许可。GrapesJS 的 `codemirror-formatting` 包声明为 MIT，并指向 CodeMirror 原版格式化插件；其包内没有独立版权文本。
- 用户确认 NovaFlow 和「品牌官网」两个内置示例均为自己或使用 AI 为 Clay 创建。示例中唯一指向外部资源的地址是 Tailwind 官方 CDN。
- 已取得 Tailwind 3.4.17 上游锁定依赖并补充其中随包提供的许可及声明；这是一份保守的上游依赖集合，并非 Play CDN 构建清单。`eastasianwidth` 0.2.0 包未附许可文件，已补充维护者公开的该版本许可；`dlv` 1.1.3 的包元数据声明为 MIT 并列明作者，但包内和上游仓库没有独立许可文件，许可说明中保留了元数据及 MIT 标准条款。
- `dlv` 的原作者许可链接不包含版权声明；Microsoft 的开源许可记录也注明了这一点，并根据包作者信息记录作者。这里保留了该不确定性，而没有编造版权年份。
- Play CDN 打包文件的精确第三方代码清单尚未核实。用户知悉这一限制并确认可据已核实信息提交苹果的第三方内容版权声明；这一确认不代表精确清单已查明。

[Electron 商店版指南](https://www.electronjs.org/docs/latest/tutorial/mac-app-store-submission-guide) · [Apple 描述文件说明](https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile) · [Mac 截图规格](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/)
