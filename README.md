# TUNO 1.12.1

TUNO 是一款本地运行的 Windows 单声部歌唱练习工具，支持音高监测、跟唱录音、练习回放和双轨智能混音。

## 启动

使用 Windows x64 和 Node.js 22.12 或更高版本。在项目根目录运行以下命令。

```powershell
npm ci
npm run desktop:dev
```

麦克风和系统音频采集由用户启动。建议佩戴耳机，使用其他软件播放伴奏时可先试唱测电平。个人录音、曲库和可选模型均保存在本机。

## 录音与混音

- 结束演唱后可为录音命名，保存后在「我的录音」中回听或重命名。
- 在有麦克风与系统伴奏分轨的录音中点击「智能混音」。A 试听调整前的效果，B 为当前设置。保存和导出使用 B。
- 人声平衡以推荐值为中心，支持微调、撤销和恢复初始设置。放弃或删除录音需要再次确认。

## 开发与验证

- `npm test` 运行本地单元测试。
- `npm run build` 构建前端。
- `npm run test:smart-mix` 使用模拟双轨输入和临时资料目录验证桌面混音与录音流程。
- `npm run test:studio-design` 检查桌面布局。
- `npm run desktop:package` 在 Windows x64 构建 MSI。正式出包需要 Git 提交及构建工具，详见 [构建脚本](desktop/build/windows.mjs)。

可选的人声分离组件需要单独配置，参见 [安装脚本](desktop/separation/setup.ps1) 和 [第三方许可与署名](desktop/separation/NOTICE.txt)。
