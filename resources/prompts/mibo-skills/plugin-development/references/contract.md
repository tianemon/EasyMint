# 插件包和管理操作

## 工具参数

`plugin_project({action,input})`。下表只列 input。方括号表示可选字段的说明，实际传 JSON 对象。不需要输入时可省略 input。

| action | 输入 | 结果与影响 |
| --- | --- | --- |
| environment | 无 | Node、操作系统、架构、编译器和 npm 位置。PATH 表示尝试从环境找，不能据此确认依赖已安装 |
| slots | 无 | 当前宿主协议、可用入口、图标和页面接口名 |
| list | 可选 query | 安装摘要。可按 ID 或标题过滤 |
| inspect | id | 当前安装标识、revision、digest、开关、页面、工具、版本、技能和服务状态 |
| read | id，可选 installed、files | 默认读草稿，installed 为 true 读安装版。默认只给清单和文件名，files 是要读正文的相对路径数组 |
| write | id、revision，可选 manifest、files、fileIds、remove、baseDigest | 新草稿修订为 0，需提供同 ID 的 manifest 或引用同 ID 的候选。普通修改合并文件，传 manifest 时会替换整份。files 是相对路径到 UTF-8 正文的对象，fileIds 是路径到已有文件 ID 的对象，remove 是要删的路径数组。baseDigest 改为从该候选或安装版的完整源码起草，仍要核对被写入的草稿修订。返回新草稿修订与文件名 |
| build | id、草稿 revision，可选 dependencies | 构建候选，返回 digest、版本、工具名、页面、样例数与执行类型 |
| import | fileId 或 bundle，可选 dependencies | 接收 .mibo.json 或 {manifest,files}，校验并暂存。不会启用 |
| test | digest | 在独立数据目录执行清单中的测试，返回通过的操作。真实程序仍能影响主机与网络 |
| install | digest、安装 revision，可选 enabled | 首次安装用 0，替换时传 inspect 得到的当前修订。更新保留总开关和原有工具偏好，返回登记和模型可见状态 |
| configure | id、安装 revision，可选 name、enabled、mode | 不给 name 作用于整包，给 name 作用于模型工具。至少给一个修改字段 |
| service | id、安装 revision、state | start、health 或 stop。健康查询不会拉起未运行的服务 |
| logs | id，可选 limit、offset | 当前插件的事件、总数和续读位置 |
| export | id | 生成含源码和构建产物的附件，返回文件引用。未自动发给任何人，不含运行数据 |
| rollback | id、安装 revision、version | version 填历史条目的数字 revision。切回旧代码同时产生新修订，不倒退数据或撤回外部影响 |
| remove | id、安装 revision | 移除安装和历史版本。独立草稿与数据保留，同名重装是新安装 |

## 工程约定

单个包是 `{manifest,files}`。manifest 必填 schema 数字 1、id、title、语义化 version。id 使用小写字母开头的小写字母、数字、下划线和连字符。title 可写字符串或含 zh-CN 和可选 en 的对象。targets 默认 ["mibo.personal"]。files 的键是项目内普通相对路径，值是 UTF-8 文本。可引用子目录，二进制资源可用 data URL。包内相对导入由 esbuild 打包。

操作放在 operations 数组，含 id、input 对象 JSON Schema、可选 output JSON Schema。执行入口二选一。

- entry 形如 `"host/main.ts#count"`，没有 # 时取默认导出。函数签名 `async function count(input,{dataDir,signal,service,callId})`，返回可 JSON 序列化的值。dataDir 是安装专用的持久目录，signal 表示当前调用取消。业务逻辑不依赖桌面、手机、其他插件或模型 SDK。
- cli 包含 command，以及可选的 args、source、filename、stdin、cwd。程序名或绝对路径直接执行，参数数组单项可用 "{字段名}"、"{script}"。可附脚本源码，默认 stdin 为完整 JSON，也可选 text 或 none。声明 output 时标准输出应为符合声明的 JSON 且退出码为 0。否则返回退出码、标准输出和错误输出。

操作只有声明 tool 才会成为模型工具。tool 需要唯一的 `ext_` 开头的 name 和准确的 description，可以有 title 与 mode。写清输入、实际作用和结果。可用模式为 direct、model-only、deferred、codemode、inherit。新包默认按需发现，可用 manifest.defaultMode 指定。工具名建议含包名，使用小写字母、数字、下划线。按需工具尚未查找时 visible 可以为 false，hidden 代表已停用或所需入口关闭。页面手动操作独立于加载方式，同一操作的工具开关关闭后也不能从页面绕过。

可选 tests 是 `{operation,input,expected}` 数组。skills 是 `{id,entry}` 数组，入口形如 `skills/cleanup/SKILL.md`，含 name 与 description 的 YAML 文件头。其下 references/ 放独立资料。可通过 `package/插件ID/技能ID` 按需读取。

需要常驻连接时可指定 service 为脚本相对路径，导出 `start({dataDir})`，返回值会作为操作上下文的 service。可导出 `health(service)` 和 `stop(service)`。显式启动或第一次运行 Node 操作时创建，停止后可重启。停用或换版会停止旧服务。普通无状态处理无需 service。

数据独立于版本。可用 dataFormat 字符串和 readsDataFormats 字符串数组声明写入格式和可读取的旧格式。切换不自动改写用户数据。版本不兼容时先设计有恢复路径的兼容读取或转换方案。

用到外部 JS 包，可在项目内提交 package.json、package-lock.json，获得依赖安装授权后传 dependencies 为 true。构建使用独立目录，跳过 npm 生命周期脚本，成功后导出包会带构建产物。原生依赖和外部 CLI 需要在目标主机单独可用。摘要验证内容一致性，无法证明来源可信。
