# 资料源 · B站原视频链接怎么取

2026-12-28 镜 让查两条 B 站视频（《130分钟·如何在物质界放一个小火球出来？》BV1qhUVzuELQ、《仪式只是形，神秘的核心是内秘的构建》BV1xukQzjEUq，UP 主 阿撒的神秘学书斋），后台查回来的路子：

- 用 B 站官方搜索接口 `api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=<标题片段>`，直接返回 bvid、author、duration、pubdate。
- 用标题片段（如「如何在物质界放一个小火球出来」「内秘的构建」）比整句更容易命中，命中后标题逐字比对确认。
- `x/web-interface/view?bvid=...` 复核常被网络层拦，三次都失败；搜索接口返回的字段已经够用，不必依赖 view。
- 拼链接：`https://www.bilibili.com/video/<BV号>`。
- ⚠️ 搜索接口有时会被挡（18:06 那次直接 all paths blocked），`search.bilibili.com` 页面又是 JS 动态渲染、抓下来的 HTML 里没有 BV 号。被挡时只能靠公共搜索结果快照，拿不到 UP 主/时长，如实说没取到。
- 2026-12-28 18:09 第二次找【BMS】☆ さくらなみきのかぜ ☆（BV1uc6zB4EMG，UP 主 Koya_Jen）时摸到的路子：网页搜索按播放量排，400 多播放的会被埋掉；**换检索词**（用曲师名「ねこみみ魔法使い」而不是曲名）就能翻出来。拿到标题和 UP 主后 BV 号从 **app 端接口** 取：`https://app.bilibili.com/x/v2/search?keyword=<关键词>&build=1&platform=android` → `items.archive[0].share.video.bvid`，还带 ptime/duration/author/mid。这个接口是那次唯一稳定给出 bvid 的。`x/web-interface/search/type` 时通时 403，日文关键词模糊匹配差；`x/web-interface/view?aid=` 全程被拒。
