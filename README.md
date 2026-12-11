# CET 翻译训练营

> 四六级翻译专项练习 · AI 智能批改

![Next.js](https://img.shields.io/badge/Next.js-16-black?logo=next.js)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react)
![Tailwind](https://img.shields.io/badge/Tailwind_CSS-4-38B2AC?logo=tailwindcss)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript)
![AI](https://img.shields.io/badge/AI-StepFun-FF6B35)

不是刷选择题，是**动笔写整句翻译**。提交后毫秒级拿到本地初评，AI 精评在后台生成并缓存；做砸的题自动进错题集，进度有曲线。

**964 道内置题**：909 道四六级真题（覆盖 23 个考次）+ 55 道手工例句。按方向 / 难度 / 来源 / 考次筛选，支持全文搜索，也可以粘贴导入你自己的题。

---

## 功能

| | |
|:---|:---|
| 🎯 **快速批改** | 与参考译文完全一致时直接秒回；其他答案毫秒级返回本地初评，AI 精评在后台生成并写入缓存。界面明确区分「参考译文匹配 / 本地初评 / AI 批改」 |
| ⚡ **极速 AI 精评** | 默认使用实测更快的 `step-5-preview`，压缩输出后通常 2–3 秒内返回；旧慢模型选择会自动迁移 |
| 🧭 **连续练习** | 一次 10 题，草稿自动保存、刷新可恢复、超时可重试，结束展示平均分与本次错题 |
| 📚 **题库浏览** | 964 题服务端搜索与分页，方向 / 难度 / 来源 / 考次四维筛选；支持复制译文和「练这题」 |
| 📕 **错题集** | 低于阈值的题自动收录，可单独集中刷；本地初评达标不会提前移出错题集，避免误判 |
| 📊 **学习统计** | 近 7 天练习量、分数分布、连续优秀 streak |
| 📥 **导入自己的题** | 粘贴即入库，支持 `原文 \| 参考译文`、`原文 => 译文` 等写法；最多 500 条，单条原文/译文不超过 4000 字符 |

> 旧版本留下的超长自定义题或超过 5000 条的自定义数据不会丢失：浏览器会保留原始内容，但暂不把超限部分发给练习/题库接口，并在页面提示，避免影响内置题使用。

## 快速开始

```bash
git clone <仓库地址> && cd cet
npm install
echo 'STEPFUN_API_KEY=你的key' > .env.local
npm run dev
```

打开 <http://localhost:3000>。练习页 `Ctrl+Enter` 直接提交。

## 配置

根目录建 `.env.local`（`.gitignore` 已忽略，不会进仓库）：

| 变量 | 必填 | 说明 |
|:---|:---:|:---|
| `STEPFUN_API_KEY` | ✅ | StepFun 的 API Key |
| `STEPFUN_API_URL` | | 接口地址，默认 `https://api.stepfun.com/step_plan/v1` |
| `STEPFUN_MODEL` | | 默认模型，默认 `step-5-preview`；旧值 `step-3.7-flash` 会自动回落到该模型 |

> `.env` 只在**服务端启动时**读一次，改完要重启 dev server。而设置页选的模型存在浏览器本地，改完立刻生效，不用重启。

## 评分速度与降级策略

- **参考译文匹配**：服务端按题目 ID 取权威译文；完全一致时直接返回 100 分，不调用 AI。
- **本地初评**：其他合法提交在毫秒级完成，检查目标语言、数字、否定、长度和文本相似度，始终返回符合接口 schema 的有效结果。
- **后台 AI 精评**：响应发出后异步调用 StepFun，使用低推理强度，只生成准确度、流畅度和简短反馈，总分由服务端计算；2.7 秒硬上限保证异常慢请求不会长期占用后台名额。
- **自动更新**：页面每 150ms 轻量轮询等待后台结果，单次轮询异常会重试，6 秒总上限会中止卡死请求；精评完成后原位替换本地初评，不重复累计练习次数，并同步修正平均分、连续记录和错题集。轮询本身不会触发新的 AI 调用。
- **缓存与并发保护**：AI 结果按翻译内容、方向、模型和版本生成 SHA-256 缓存键，默认缓存 10 分钟、最多 500 条；后台精评最多 8 个并发，超限时保留本地初评。
- **故障降级**：AI 超时、401/500、无效 JSON 或并发已满时，接口仍返回有效的本地初评，不暴露上游原始错误。
- **可选同步等待**：`POST /api/evaluate` 默认不等待 AI；调试或特殊调用可传 `waitForAi: true`，但该路径受 AI 耗时影响，不属于默认速度保障。

## 目录结构

```
src/
  app/
    page.tsx                   首页：设置 / 入口 / 导入
    practice/[direction]/      练习与批改
    wrong/  stats/  bank/      错题集 / 统计 / 题库
    settings/                  模型切换、连接与编码诊断
    api/
      evaluate/route.ts        批改（服务端查表取参考译文，返回耗时）
      practice/session/route.ts 一次生成 10 题练习会话
      bank/route.ts             服务端题库搜索、筛选与分页
      config/route.ts          公开配置（永不返回 key）
      diagnose/route.ts        编码诊断
  lib/
    data.ts       服务端内置题库与查询（964 题）
    stepfun.ts    StepFun 客户端（OpenAI 兼容）
    models.ts     模型白名单
    encoding.ts   GBK 乱码检测与还原
    storage.ts    localStorage 状态
  components/     UI 组件
data/bank/        真题抽取结果（由 scripts/extract-translations.py 生成）
```

## 技术栈

Next.js 16（App Router / Turbopack）· React 19 · Tailwind CSS 4 · TypeScript · StepFun API

---

## 三个值得一提的实现细节

**题库不整包下发。** 909 道真题保留在服务端，浏览器只拿当前页的 20 题；练习页一次取回 10 题，后续切题在本地完成，避免每次随机都扫描整库。

**参考译文不信任客户端。** 内置题批改时服务端按 `sentenceId` 查表取权威原文与参考译文，忽略客户端伪造的同名字段；内置题没有参考译文时交给 AI 生成，不会用客户端译文触发“秒回 100 分”。只有自定义或未知题目才使用浏览器提供的参考译文。

**GBK 乱码就地拦截。** 中文在个别链路上会退化成"GBK 字节被当成 UTF-8 解读"的乱码（`学习` → `ѧϰ`）。路由先检测：能高置信度还原就还原，还原不了返回 `422 ENCODING_CORRUPTED`，不拿乱码去问 AI。
