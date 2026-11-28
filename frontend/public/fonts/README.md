# 自托管字体预留

当前使用本机字体平滑回退，不加载外部 CDN。可将有授权的 Ubuntu Mono 与按 unicode-range 分片的 Noto Sans SC woff2 放在本目录，在 src/styles.css 中添加 font-display: swap 的 @font-face。正文和 .font-mono-time 已提供指定字体栈。
