// 渲染层通过启动快照读取语言，首次绘制即使用目标语言，不接触或翻译用户日志。
const L = (key) => window.logcatch.initialTheme.messages?.[key] ?? key;
