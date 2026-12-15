# PocketBlock

[![deploy](https://github.com/HuaJianX/PocketBlock/actions/workflows/pages.yml/badge.svg)](https://github.com/HuaJianX/PocketBlock/actions/workflows/pages.yml)

把地图上的任意街区，变成一小块能转着看的微缩城市。

在地图上点一个位置，程序会读取附近的 OpenStreetMap 矢量瓦片，把建筑轮廓、道路、绿地和水面拆出来，再用 Three.js 实时搭成场景。房子不是贴图，车辆也不是视频循环，里面的窗户、路灯、树和天气都是按当前街区现场生成的。

在线试玩：<https://huajianx.github.io/PocketBlock/>

![PocketBlock 页面预览](docs/preview.png)

也可以直接看一张[导出的明信片](docs/postcard.png)。

## 现在能玩什么

- 搜索地点、地图点选，内置里斯本、上海、巴黎、纽约、东京和墨西哥城六个入口
- 拖动旋转、滚轮缩放；默认样例是阿尔法玛，包含 280 栋建筑、119 条道路和 52 辆小车
- 拖动时间条切换白天、黄昏和夜晚；入夜后窗户、路灯和车灯会亮
- 晴、雨、雪三种天气，雨和雪都有独立粒子效果
- 暂停/继续车辆、云层和天气动画
- 地点、时间、天气一起写进链接，复制后打开看到的是同一个场景
- 导出 1600 × 1200 的 PNG 明信片
- 手机尺寸下也能选点、旋转和切换天气

页面第一次打开不请求地图。阿尔法玛的样例数据直接放在仓库里，所以接口慢或者断网时也能先看到一个完整街区。

## 怎么跑

需要 Node.js 20.19 或更高版本。

```bash
npm install
npm run dev
```

生产构建：

```bash
npm run build
npm run preview
```

构建结果在 `dist/`，资源全是相对路径，可以直接丢到 GitHub Pages。

## 街区是怎么搭出来的

1. Leaflet 负责地图显示和点选，Photon 负责地址搜索。
2. 正常路径是读取 OpenFreeMap 的第 14 级矢量瓦片，一次取中心点周围 3 × 3 块。
3. `@mapbox/vector-tile` 在浏览器里解 PBF，提取 `building`、`transportation`、`park`、`water` 等图层。
4. 经纬度投影成以选中点为中心的米制坐标，再截到约 588 米的方形底座内。
5. 建筑轮廓挤出成楼体，道路拉成带状网格；窗户用两个 `InstancedMesh`，一个亮灯、一个不亮。车辆沿道路折线移动。
6. 矢量瓦片失败时会再试 Overpass；两边都连不上，就用坐标生成一个虚构街区。界面会明确写“离线街区”，不会假装它是真实地图。

默认样例可以重新拉取：

```bash
npm run fetch:sample
```

## 文件都在哪

```text
src/
  main.ts                   界面状态、选点、分享和明信片
  scene/PocketBlockScene.ts Three.js 场景和动画
  lib/osm.ts                矢量瓦片解码、Overpass 兜底
  data/fallback.ts          离线时生成虚构街区
  data/sample-block.json    阿尔法玛真实地图样例
  styles.css                页面样式和移动端布局
```

## 已知问题

- OpenFreeMap、Photon 和 Overpass 都是公开服务，国内网络下偶尔会慢或者连不上。连不上时能落回虚构街区，但虚构街区不会对应真实建筑。
- 第一版只处理普通建筑面和线道路，复杂 multipolygon 的内部孔洞、地下通道、高架层级都没有还原。
- 车辆只按道路中心线往返，没做红绿灯、单行道和路口转向。
- 同时生成十几个街区也不会自动缓存瓦片，每次都会重新请求。
- 移动端能正常打开，但大块街区在低端手机上帧率一般。

## 后面想补的

- [ ] 导出 WebM/GIF 明信片
- [ ] 本地缓存已经解出的街区
- [ ] 地铁、电车和桥梁
- [ ] 几种可切换的建筑配色，比如海边、雪城、老城区
- [ ] 给国内地址搜索补一个更稳的接口
- [ ] 自动识别页面卡顿并降低阴影精度

## 数据与许可

代码使用 [MIT License](LICENSE)。

样例和在线加载的街区来自 OpenStreetMap，地图数据 © OpenStreetMap contributors，按 ODbL 提供。矢量瓦片由 [OpenFreeMap](https://openfreemap.org/) 提供，图层结构来自 OpenMapTiles。地址搜索使用 [Photon](https://photon.komoot.io/)。
