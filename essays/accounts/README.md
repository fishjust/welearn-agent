# 各账号专属作文目录

`solve_writing.mjs` 按登录账号自动取稿：

```text
essays/accounts/<accountKey>/<sco>.txt
```

`accountKey = sha256("welearn-account:" + 平台实时 UID) 的前 12 位十六进制`。目录里的 `.txt` 只留在本机，`.gitignore` 已排除；请勿把同学的稿子或别人的作文复制到另一个账号目录。

缺稿时脚本会以 `stage=missing-essay` 停止。请由 Agent 按该账号自己的语气和构思新写一篇，再预检与提交。脚本也会拒绝与已有稿相同或高度近似（5-gram Jaccard ≥ 0.55）的内容。
