'use strict';

// optimize-16 w1a unit 0.14 (2026-09-25): THE post "vs usual" rule,
// DESIGN-1.6 §4.6 — electron/v2/read-models/presentation/post-performance.js.
//
// The fixture below is copied read-only from the cloned profile
// (sqlite3 -readonly …/scratchpad/profile/fanmetrics.sqlite) on
// 2026-09-25: every Elias Thorne upload on the instagram, facebook, tiktok and
// youtube connections published on or after 2026-06-10, and every one of their
// post_metric_points captured before 2026-09-22T06:00Z. Nothing in it is typed
// by hand. Rows: [id, platform_key, base_platform, post_type, url (Instagram
// only), published_at] and [post_id, captured_at, views, likes].
//
// The Voice creative is four uploads: Facebook 1631 (Sep 14, day-only date),
// Instagram 1651 (the 4,221,780-view reel, Sep 15), YouTube 1646 (Sep 16) and
// TikTok 1644 (Sep 19).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const pp = require('../electron/v2/read-models/presentation/post-performance');

const {
  PERF_RULE, BASIS, publishInfo, ageAt, ageWords, categoryOf, metricFor, ratioText,
  postPerformance, groupPerformance, compareByUsual, bestOf, needsAttention, loadPostPerformance,
} = pp;

const FX_POSTS = [
  [1482, "facebook", "facebook", "post", null, "2026-06-24T21:34:41.268Z"],
  [1483, "instagram", "instagram", "image", "https://www.instagram.com/p/JS03i_5-o8e/", "2026-06-24T03:08:17.000Z"],
  [1485, "tiktok", "tiktok", "short", null, "2026-06-24T23:53:38.000Z"],
  [1504, "facebook", "facebook", "post", null, "2026-06-23T05:00:00.000Z"],
  [1528, "instagram", "instagram", "image", "https://www.instagram.com/p/6SNuriwNRDy/", "2026-07-10T22:47:30.000Z"],
  [1545, "facebook", "facebook", "video", null, "2026-07-29T05:00:00.000Z"],
  [1547, "tiktok", "tiktok", "short", null, "2026-07-29T21:45:29.000Z"],
  [1549, "instagram", "instagram", "reel", "https://www.instagram.com/reel/viQVWxfbgf3/", "2026-07-29T21:50:44.000Z"],
  [1553, "tiktok", "tiktok", "short", null, "2026-08-04T16:23:50.000Z"],
  [1554, "instagram", "instagram", "reel", "https://www.instagram.com/reel/X8yjMV8h6QW/", "2026-08-04T16:28:21.000Z"],
  [1574, "instagram", "instagram", "image", "https://www.instagram.com/p/fw18VksdAOe/", "2026-08-05T21:16:29.000Z"],
  [1578, "tiktok", "tiktok", "short", null, "2026-08-13T01:02:54.000Z"],
  [1579, "facebook", "facebook", "video", null, "2026-08-12T05:00:00.000Z"],
  [1581, "instagram", "instagram", "reel", "https://www.instagram.com/reel/1AMgX5hsEGU/", "2026-08-13T01:06:49.000Z"],
  [1582, "instagram", "instagram", "image", "https://www.instagram.com/p/0Vr13Kw5Otw/", "2026-08-10T19:36:58.000Z"],
  [1602, "instagram", "instagram", "image", "https://www.instagram.com/p/zZWaIhH6_JI/", "2026-08-31T18:08:36.000Z"],
  [1603, "instagram", "instagram", "reel", "https://www.instagram.com/reel/LC5nxSy01i3/", "2026-08-28T02:14:09.000Z"],
  [1604, "tiktok", "tiktok", "short", null, "2026-08-28T02:09:42.000Z"],
  [1605, "facebook", "facebook", "video", null, "2026-08-27T05:00:00.000Z"],
  [1610, "tiktok", "tiktok", "short", null, "2026-09-05T22:05:09.000Z"],
  [1611, "tiktok", "tiktok", "short", null, "2026-09-04T19:27:02.000Z"],
  [1615, "youtube", "youtube", "video", null, "2026-08-28T02:17:10Z"],
  [1616, "facebook", "facebook", "video", null, "2026-09-05T05:00:00.000Z"],
  [1617, "facebook", "facebook", "video", null, "2026-09-04T05:00:00.000Z"],
  [1618, "facebook", "facebook", "post", null, "2026-09-04T05:00:00.000Z"],
  [1619, "facebook", "facebook", "video", null, "2026-09-02T05:00:00.000Z"],
  [1621, "instagram", "instagram", "reel", "https://www.instagram.com/reel/BQV9PAO1ZDb/", "2026-09-05T22:07:21.000Z"],
  [1630, "tiktok", "tiktok", "short", null, "2026-09-09T15:02:25.000Z"],
  [1631, "facebook", "facebook", "video", null, "2026-09-14T05:00:00.000Z"],
  [1632, "facebook", "facebook", "video", null, "2026-09-13T05:00:00.000Z"],
  [1633, "facebook", "facebook", "video", null, "2026-09-10T05:00:00.000Z"],
  [1634, "facebook", "facebook", "video", null, "2026-09-09T05:00:00.000Z"],
  [1637, "instagram", "instagram", "reel", "https://www.instagram.com/reel/Q_SO7hYUKR6/", "2026-09-09T15:04:32.000Z"],
  [1638, "instagram", "instagram", "image", "https://www.instagram.com/p/j9ix9jDOSH7/", "2026-09-08T18:17:28.000Z"],
  [1644, "tiktok", "tiktok", "short", null, "2026-09-19T19:27:06.000Z"],
  [1645, "youtube", "youtube", "short", null, "2026-09-19T19:23:42Z"],
  [1646, "youtube", "youtube", "short", null, "2026-09-16T03:01:11Z"],
  [1647, "facebook", "facebook", "video", null, "2026-09-16T18:05:44.043Z"],
  [1648, "facebook", "facebook", "video", null, "2026-09-16T18:05:44.043Z"],
  [1649, "facebook", "facebook", "post", null, "2026-07-10T05:00:00.000Z"],
  [1650, "instagram", "instagram", "image", "https://www.instagram.com/p/AdRPk5yAaNu/", "2026-09-17T15:59:15.000Z"],
  [1651, "instagram", "instagram", "reel", "https://www.instagram.com/reel/NCQIrbYqTR0/", "2026-09-15T18:06:30.000Z"],
  [1652, "instagram", "instagram", "reel", "https://www.instagram.com/reel/TrdX5KNLugM/", "2026-09-14T02:36:33.000Z"],
  [1653, "instagram", "instagram", "reel", "https://www.instagram.com/reel/hZv06IkLVbS/", "2026-09-10T15:48:47.000Z"],
  [1654, "instagram", "instagram", "reel", "https://www.instagram.com/reel/UwFmJHsCOEE/", "2026-09-04T19:30:44.000Z"],
];
const FX_POINTS = [
  [1482, "2026-06-24T15:19:47.404Z", null, 91],
  [1482, "2026-06-26T14:20:05.264Z", null, 123],
  [1482, "2026-06-29T16:41:28.964Z", null, 130],
  [1482, "2026-06-30T21:34:47.626Z", null, 130],
  [1482, "2026-06-30T21:34:47.657Z", 0, 130],
  [1483, "2026-06-24T15:21:01.097Z", null, 584],
  [1483, "2026-06-26T14:21:32.466Z", null, 934],
  [1483, "2026-06-29T16:42:49.709Z", null, 1017],
  [1483, "2026-06-30T21:36:01.447Z", null, 1035],
  [1483, "2026-07-01T13:01:46.065Z", null, 1040],
  [1483, "2026-07-01T15:02:34.234Z", null, 1041],
  [1483, "2026-07-02T17:46:43.659Z", null, 1048],
  [1483, "2026-07-05T23:48:47.164Z", null, 1072],
  [1483, "2026-07-06T15:12:27.477Z", null, 1076],
  [1483, "2026-07-08T23:24:06.704Z", null, 1081],
  [1483, "2026-07-09T14:45:25.804Z", null, 1081],
  [1483, "2026-07-09T17:05:42.591Z", null, 1081],
  [1483, "2026-07-10T19:00:34.600Z", null, 1082],
  [1483, "2026-07-12T17:47:23.532Z", null, 1084],
  [1483, "2026-07-12T17:59:39.240Z", null, 1084],
  [1483, "2026-07-13T15:28:17.691Z", null, 1086],
  [1483, "2026-07-13T15:34:01.906Z", null, 1086],
  [1483, "2026-07-13T15:54:22.997Z", null, 1086],
  [1483, "2026-07-13T16:00:04.100Z", null, 1086],
  [1483, "2026-07-15T02:16:16.245Z", null, 1090],
  [1483, "2026-07-16T05:13:17.368Z", null, 1094],
  [1483, "2026-07-16T15:24:18.650Z", null, 1096],
  [1483, "2026-07-20T16:43:20.534Z", null, 1103],
  [1483, "2026-07-22T16:06:39.397Z", null, 1103],
  [1483, "2026-07-27T15:57:35.867Z", null, 1106],
  [1483, "2026-07-28T19:27:12.235Z", null, 1109],
  [1483, "2026-07-30T15:56:41.244Z", null, 1111],
  [1483, "2026-08-03T17:08:33.672Z", null, 1113],
  [1483, "2026-08-05T14:43:06.817Z", null, 1114],
  [1483, "2026-08-06T16:43:58.065Z", null, 1115],
  [1483, "2026-08-18T17:03:39.090Z", null, 1118],
  [1483, "2026-08-24T21:07:46.745Z", null, 1118],
  [1483, "2026-08-25T18:16:54.418Z", null, 1118],
  [1483, "2026-08-25T18:16:54.453Z", null, 1118],
  [1483, "2026-08-31T19:07:00.926Z", null, 1118],
  [1483, "2026-08-31T19:07:00.963Z", null, 1118],
  [1483, "2026-09-08T15:36:05.024Z", null, 1120],
  [1483, "2026-09-08T15:36:05.060Z", null, 1120],
  [1483, "2026-09-14T19:04:06.326Z", null, 1120],
  [1483, "2026-09-14T19:04:06.373Z", null, 1120],
  [1483, "2026-09-21T18:07:26.460Z", null, 1124],
  [1483, "2026-09-21T18:07:26.500Z", null, 1124],
  [1483, "2026-09-21T21:01:03.881Z", null, 1124],
  [1483, "2026-09-21T21:01:03.921Z", null, 1124],
  [1485, "2026-06-26T14:19:58.144Z", 1553, 169],
  [1485, "2026-06-29T16:41:19.387Z", 2210, 250],
  [1485, "2026-06-30T21:34:40.940Z", 2422, 270],
  [1485, "2026-07-01T13:00:14.471Z", 2549, 277],
  [1485, "2026-07-01T15:01:04.404Z", 2564, 277],
  [1485, "2026-07-02T17:45:15.419Z", 2726, 296],
  [1485, "2026-07-05T23:46:42.584Z", 3233, 350],
  [1485, "2026-07-06T15:10:10.978Z", 3298, 354],
  [1485, "2026-07-08T23:21:52.377Z", 3670, 385],
  [1485, "2026-07-09T14:43:12.393Z", 3766, 390],
  [1485, "2026-07-10T18:58:21.681Z", 3948, 407],
  [1485, "2026-07-12T17:45:24.348Z", 4234, 438],
  [1485, "2026-07-12T17:57:32.596Z", 4234, 438],
  [1485, "2026-07-13T15:26:09.628Z", 4398, 455],
  [1485, "2026-07-13T15:52:20.344Z", 4403, 455],
  [1485, "2026-07-15T02:13:39.314Z", 4579, 474],
  [1485, "2026-07-16T05:11:58.966Z", 4713, 491],
  [1485, "2026-07-16T15:22:54.116Z", 4766, 494],
  [1485, "2026-07-20T16:41:54.275Z", 5240, 551],
  [1485, "2026-07-22T16:05:25.367Z", 5514, 588],
  [1485, "2026-07-27T15:56:16.733Z", 6144, 664],
  [1485, "2026-07-28T19:25:58.148Z", 6289, 683],
  [1485, "2026-07-30T15:55:19.007Z", 6541, 713],
  [1485, "2026-08-03T17:07:47.071Z", 7129, 769],
  [1485, "2026-08-05T14:42:22.095Z", 7311, 790],
  [1485, "2026-08-18T17:02:20.988Z", 8088, 863],
  [1485, "2026-08-24T21:06:31.872Z", 8376, 891],
  [1485, "2026-08-25T18:15:37.122Z", 8400, 895],
  [1485, "2026-08-25T18:15:37.157Z", 8400, 895],
  [1485, "2026-08-31T19:07:26.044Z", 8510, 897],
  [1485, "2026-08-31T19:07:26.073Z", 8510, 897],
  [1485, "2026-09-01T20:29:23.845Z", 8529, 899],
  [1485, "2026-09-01T20:29:23.876Z", 8529, 899],
  [1485, "2026-09-08T15:34:23.369Z", 8624, 903],
  [1485, "2026-09-08T15:34:23.400Z", 8624, 903],
  [1485, "2026-09-14T19:02:31.327Z", 8681, 906],
  [1485, "2026-09-14T19:02:31.364Z", 8681, 906],
  [1485, "2026-09-21T18:05:44.633Z", 8836, 910],
  [1485, "2026-09-21T18:05:44.663Z", 8836, 910],
  [1504, "2026-07-01T13:00:16.918Z", null, 130],
  [1504, "2026-07-01T13:45:32.836Z", null, 130],
  [1504, "2026-07-01T15:01:09.926Z", null, 130],
  [1504, "2026-07-02T02:07:06.033Z", null, 130],
  [1504, "2026-07-02T02:55:22.363Z", null, 130],
  [1504, "2026-07-02T17:45:23.201Z", null, 130],
  [1504, "2026-07-05T23:46:48.470Z", null, 130],
  [1504, "2026-07-06T02:01:45.546Z", null, 130],
  [1504, "2026-07-06T15:10:20.149Z", null, 130],
  [1504, "2026-07-06T16:40:47.965Z", null, 130],
  [1504, "2026-07-08T23:22:03.781Z", null, 130],
  [1504, "2026-07-09T14:43:26.422Z", null, 130],
  [1504, "2026-07-10T18:58:33.938Z", null, 130],
  [1504, "2026-07-12T17:45:37.293Z", null, 130],
  [1504, "2026-07-12T17:57:41.891Z", null, 130],
  [1504, "2026-07-13T15:26:18.540Z", null, 130],
  [1504, "2026-07-13T15:32:02.546Z", null, 130],
  [1504, "2026-07-13T15:52:29.401Z", null, 130],
  [1504, "2026-07-15T02:13:45.228Z", null, 130],
  [1504, "2026-07-15T16:14:48.433Z", null, 130],
  [1504, "2026-07-16T05:12:10.129Z", null, 130],
  [1504, "2026-07-16T15:23:09.037Z", null, 130],
  [1504, "2026-07-20T16:42:03.658Z", null, 130],
  [1504, "2026-07-22T16:05:39.576Z", null, 130],
  [1504, "2026-07-27T15:56:30.449Z", null, 130],
  [1504, "2026-07-28T19:26:09.170Z", null, 130],
  [1504, "2026-07-30T15:53:07.994Z", null, 130],
  [1504, "2026-07-30T15:55:27.368Z", null, 130],
  [1504, "2026-08-03T17:07:55.870Z", null, 130],
  [1504, "2026-08-05T14:42:32.757Z", null, 130],
  [1504, "2026-08-06T16:42:57.473Z", null, 130],
  [1504, "2026-08-18T17:02:31.565Z", null, 130],
  [1504, "2026-08-24T21:06:28.930Z", null, 130],
  [1504, "2026-08-25T18:15:45.609Z", null, 130],
  [1504, "2026-08-25T18:15:45.639Z", 0, 130],
  [1504, "2026-08-31T19:17:49.532Z", null, 130],
  [1504, "2026-08-31T19:17:49.566Z", null, 130],
  [1504, "2026-09-08T15:34:46.615Z", null, 131],
  [1504, "2026-09-08T15:34:46.651Z", null, 131],
  [1504, "2026-09-21T18:06:07.911Z", null, 131],
  [1504, "2026-09-21T18:06:07.944Z", null, 131],
  [1528, "2026-07-12T17:47:23.532Z", null, 159],
  [1528, "2026-07-12T17:59:39.240Z", null, 159],
  [1528, "2026-07-13T15:28:17.691Z", null, 173],
  [1528, "2026-07-13T15:34:01.906Z", null, 173],
  [1528, "2026-07-13T15:54:22.997Z", null, 173],
  [1528, "2026-07-13T16:00:04.100Z", null, 173],
  [1528, "2026-07-15T02:16:16.245Z", null, 185],
  [1528, "2026-07-16T05:13:17.368Z", null, 193],
  [1528, "2026-07-16T15:24:18.650Z", null, 193],
  [1528, "2026-07-20T16:43:20.534Z", null, 201],
  [1528, "2026-07-22T16:06:39.397Z", null, 204],
  [1528, "2026-07-27T15:57:35.867Z", null, 208],
  [1528, "2026-07-28T19:27:12.235Z", null, 211],
  [1528, "2026-07-30T15:56:41.244Z", null, 212],
  [1528, "2026-08-03T17:08:33.672Z", null, 212],
  [1528, "2026-08-05T14:43:06.817Z", null, 213],
  [1528, "2026-08-06T16:43:58.065Z", null, 213],
  [1528, "2026-08-18T17:03:39.090Z", null, 214],
  [1528, "2026-08-24T21:07:46.745Z", null, 214],
  [1528, "2026-08-25T18:16:54.418Z", null, 214],
  [1528, "2026-08-25T18:16:54.453Z", null, 214],
  [1528, "2026-08-31T19:07:00.926Z", null, 214],
  [1528, "2026-08-31T19:07:00.963Z", null, 214],
  [1528, "2026-09-08T15:36:05.024Z", null, 214],
  [1528, "2026-09-08T15:36:05.060Z", null, 214],
  [1528, "2026-09-14T19:04:06.326Z", null, 214],
  [1528, "2026-09-14T19:04:06.373Z", null, 214],
  [1528, "2026-09-21T18:07:26.460Z", null, 216],
  [1528, "2026-09-21T18:07:26.500Z", null, 216],
  [1528, "2026-09-21T21:01:03.881Z", null, 216],
  [1528, "2026-09-21T21:01:03.921Z", null, 216],
  [1545, "2026-07-30T15:53:07.994Z", 376, 20],
  [1545, "2026-07-30T15:55:27.368Z", 376, 20],
  [1545, "2026-08-03T17:07:55.870Z", 1061, 20],
  [1545, "2026-08-05T14:42:32.757Z", 1147, 21],
  [1545, "2026-08-06T16:42:57.473Z", 1162, 21],
  [1545, "2026-08-18T17:02:31.565Z", 1248, 21],
  [1545, "2026-08-24T21:06:28.930Z", 1267, 73],
  [1545, "2026-08-25T18:15:45.609Z", 1272, 21],
  [1545, "2026-08-25T18:15:45.639Z", 1272, 21],
  [1545, "2026-08-31T19:17:49.532Z", 1287, 21],
  [1545, "2026-08-31T19:17:49.566Z", 1287, 21],
  [1545, "2026-09-08T15:34:46.615Z", 1326, 21],
  [1545, "2026-09-08T15:34:46.651Z", 1326, 21],
  [1545, "2026-09-21T18:06:07.911Z", null, 92],
  [1545, "2026-09-21T18:06:07.944Z", null, 92],
  [1547, "2026-07-30T15:55:19.007Z", 2944, 373],
  [1547, "2026-08-03T17:07:47.071Z", 4540, 546],
  [1547, "2026-08-05T14:42:22.095Z", 4848, 585],
  [1547, "2026-08-18T17:02:20.988Z", 5878, 651],
  [1547, "2026-08-24T21:06:31.872Z", 6267, 672],
  [1547, "2026-08-25T18:15:37.122Z", 6295, 675],
  [1547, "2026-08-25T18:15:37.157Z", 6295, 675],
  [1547, "2026-08-31T19:07:26.044Z", 6508, 686],
  [1547, "2026-08-31T19:07:26.073Z", 6508, 686],
  [1547, "2026-09-01T20:29:23.845Z", 6547, 689],
  [1547, "2026-09-01T20:29:23.876Z", 6547, 689],
  [1547, "2026-09-08T15:34:23.369Z", 6791, 715],
  [1547, "2026-09-08T15:34:23.400Z", 6791, 715],
  [1547, "2026-09-14T19:02:31.327Z", 7022, 738],
  [1547, "2026-09-14T19:02:31.364Z", 7022, 738],
  [1547, "2026-09-21T18:05:44.633Z", 7501, 790],
  [1547, "2026-09-21T18:05:44.663Z", 7501, 790],
  [1549, "2026-07-30T15:56:41.244Z", 6088, 294],
  [1549, "2026-08-03T17:08:33.672Z", 8684, 423],
  [1549, "2026-08-05T14:43:06.817Z", 9083, 438],
  [1549, "2026-08-06T16:43:58.065Z", 9249, 452],
  [1549, "2026-08-18T17:03:39.090Z", 10109, 495],
  [1549, "2026-08-24T21:07:46.745Z", 10268, 502],
  [1549, "2026-08-25T18:16:54.418Z", 10301, 503],
  [1549, "2026-08-25T18:16:54.453Z", 10301, 503],
  [1549, "2026-08-31T19:07:00.926Z", 10406, 503],
  [1549, "2026-08-31T19:07:00.963Z", 10406, 503],
  [1549, "2026-09-08T15:36:05.024Z", 10591, 511],
  [1549, "2026-09-08T15:36:05.060Z", 10591, 511],
  [1549, "2026-09-14T19:04:06.326Z", 10686, 511],
  [1549, "2026-09-14T19:04:06.373Z", 10686, 511],
  [1549, "2026-09-21T18:07:26.460Z", 18090, 689],
  [1549, "2026-09-21T18:07:26.500Z", 18090, 689],
  [1549, "2026-09-21T21:01:03.881Z", 18150, 689],
  [1549, "2026-09-21T21:01:03.921Z", 18150, 689],
  [1553, "2026-08-05T14:42:22.095Z", 1289, 83],
  [1553, "2026-08-18T17:02:20.988Z", 2418, 115],
  [1553, "2026-08-24T21:06:31.872Z", 2623, 117],
  [1553, "2026-08-25T18:15:37.122Z", 2647, 117],
  [1553, "2026-08-25T18:15:37.157Z", 2647, 117],
  [1553, "2026-08-31T19:07:26.044Z", 2792, 117],
  [1553, "2026-08-31T19:07:26.073Z", 2792, 117],
  [1553, "2026-09-01T20:29:23.845Z", 2818, 118],
  [1553, "2026-09-01T20:29:23.876Z", 2818, 118],
  [1553, "2026-09-08T15:34:23.369Z", 2945, 120],
  [1553, "2026-09-08T15:34:23.400Z", 2945, 120],
  [1553, "2026-09-14T19:02:31.327Z", 3004, 120],
  [1553, "2026-09-14T19:02:31.364Z", 3004, 120],
  [1553, "2026-09-21T18:05:44.633Z", 3218, 121],
  [1553, "2026-09-21T18:05:44.663Z", 3218, 121],
  [1554, "2026-08-05T14:43:06.817Z", 8350, 190],
  [1554, "2026-08-06T16:43:58.065Z", 9464, 213],
  [1554, "2026-08-18T17:03:39.090Z", 11017, 244],
  [1554, "2026-08-24T21:07:46.745Z", 11161, 245],
  [1554, "2026-08-25T18:16:54.418Z", 11180, 245],
  [1554, "2026-08-25T18:16:54.453Z", 11180, 245],
  [1554, "2026-08-31T19:07:00.926Z", 11302, 245],
  [1554, "2026-08-31T19:07:00.963Z", 11302, 245],
  [1554, "2026-09-08T15:36:05.024Z", 11474, 246],
  [1554, "2026-09-08T15:36:05.060Z", 11474, 246],
  [1554, "2026-09-14T19:04:06.326Z", 11540, 247],
  [1554, "2026-09-14T19:04:06.373Z", 11540, 247],
  [1554, "2026-09-21T18:07:26.460Z", 19358, 290],
  [1554, "2026-09-21T18:07:26.500Z", 19358, 290],
  [1554, "2026-09-21T21:01:03.881Z", 19411, 290],
  [1554, "2026-09-21T21:01:03.921Z", 19411, 290],
  [1574, "2026-08-06T16:43:58.065Z", null, 74],
  [1574, "2026-08-18T17:03:39.090Z", null, 115],
  [1574, "2026-08-24T21:07:46.745Z", null, 115],
  [1574, "2026-08-25T18:16:54.418Z", null, 115],
  [1574, "2026-08-25T18:16:54.453Z", null, 115],
  [1574, "2026-08-31T19:07:00.926Z", null, 116],
  [1574, "2026-08-31T19:07:00.963Z", null, 116],
  [1574, "2026-09-08T15:36:05.024Z", null, 117],
  [1574, "2026-09-08T15:36:05.060Z", null, 117],
  [1574, "2026-09-14T19:04:06.326Z", null, 117],
  [1574, "2026-09-14T19:04:06.373Z", null, 117],
  [1574, "2026-09-21T18:07:26.460Z", null, 119],
  [1574, "2026-09-21T18:07:26.500Z", null, 119],
  [1574, "2026-09-21T21:01:03.881Z", null, 119],
  [1574, "2026-09-21T21:01:03.921Z", null, 119],
  [1578, "2026-08-18T17:02:20.988Z", 4679, 494],
  [1578, "2026-08-24T21:06:31.872Z", 5857, 598],
  [1578, "2026-08-25T18:15:37.122Z", 5989, 611],
  [1578, "2026-08-25T18:15:37.157Z", 5989, 611],
  [1578, "2026-08-31T19:07:26.044Z", 6716, 670],
  [1578, "2026-08-31T19:07:26.073Z", 6716, 670],
  [1578, "2026-09-01T20:29:23.845Z", 6819, 684],
  [1578, "2026-09-01T20:29:23.876Z", 6819, 684],
  [1578, "2026-09-08T15:34:23.369Z", 7446, 731],
  [1578, "2026-09-08T15:34:23.400Z", 7446, 731],
  [1578, "2026-09-14T19:02:31.327Z", 7735, 756],
  [1578, "2026-09-14T19:02:31.364Z", 7735, 756],
  [1578, "2026-09-21T18:05:44.633Z", 8217, 798],
  [1578, "2026-09-21T18:05:44.663Z", 8217, 798],
  [1579, "2026-08-18T17:02:31.565Z", 1380, 44],
  [1579, "2026-08-24T21:06:28.930Z", 1540, 44],
  [1579, "2026-08-25T18:15:45.609Z", 1544, 44],
  [1579, "2026-08-25T18:15:45.639Z", 1544, 44],
  [1579, "2026-08-31T19:17:49.532Z", 1577, 86],
  [1579, "2026-08-31T19:17:49.566Z", 1577, 86],
  [1579, "2026-09-08T15:34:46.615Z", 1632, 44],
  [1579, "2026-09-08T15:34:46.651Z", 1632, 44],
  [1579, "2026-09-21T18:06:07.911Z", null, 50],
  [1579, "2026-09-21T18:06:07.944Z", null, 50],
  [1581, "2026-08-18T17:03:39.090Z", 12258, 556],
  [1581, "2026-08-24T21:07:46.745Z", 12991, 596],
  [1581, "2026-08-25T18:16:54.418Z", 13069, 600],
  [1581, "2026-08-25T18:16:54.453Z", 13069, 600],
  [1581, "2026-08-31T19:07:00.926Z", 13343, 608],
  [1581, "2026-08-31T19:07:00.963Z", 13343, 608],
  [1581, "2026-09-08T15:36:05.024Z", 13692, 626],
  [1581, "2026-09-08T15:36:05.060Z", 13692, 626],
  [1581, "2026-09-14T19:04:06.326Z", 13849, 628],
  [1581, "2026-09-14T19:04:06.373Z", 13849, 628],
  [1581, "2026-09-21T18:07:26.460Z", 25922, 966],
  [1581, "2026-09-21T18:07:26.500Z", 25922, 966],
  [1581, "2026-09-21T21:01:03.881Z", 26005, 968],
  [1581, "2026-09-21T21:01:03.921Z", 26005, 968],
  [1582, "2026-08-18T17:03:39.090Z", null, 243],
  [1582, "2026-08-24T21:07:46.745Z", null, 253],
  [1582, "2026-08-25T18:16:54.418Z", null, 253],
  [1582, "2026-08-25T18:16:54.453Z", null, 253],
  [1582, "2026-08-31T19:07:00.926Z", null, 254],
  [1582, "2026-08-31T19:07:00.963Z", null, 254],
  [1582, "2026-09-08T15:36:05.024Z", null, 255],
  [1582, "2026-09-08T15:36:05.060Z", null, 255],
  [1582, "2026-09-14T19:04:06.326Z", null, 256],
  [1582, "2026-09-14T19:04:06.373Z", null, 256],
  [1582, "2026-09-21T18:07:26.460Z", null, 259],
  [1582, "2026-09-21T18:07:26.500Z", null, 259],
  [1582, "2026-09-21T21:01:03.881Z", null, 259],
  [1582, "2026-09-21T21:01:03.921Z", null, 259],
  [1602, "2026-08-31T19:07:00.926Z", null, 94],
  [1602, "2026-08-31T19:07:00.963Z", null, 94],
  [1602, "2026-09-08T15:36:05.024Z", null, 399],
  [1602, "2026-09-08T15:36:05.060Z", null, 399],
  [1602, "2026-09-14T19:04:06.326Z", null, 411],
  [1602, "2026-09-14T19:04:06.373Z", null, 411],
  [1602, "2026-09-21T18:07:26.460Z", null, 424],
  [1602, "2026-09-21T18:07:26.500Z", null, 424],
  [1602, "2026-09-21T21:01:03.881Z", null, 424],
  [1602, "2026-09-21T21:01:03.921Z", null, 424],
  [1603, "2026-08-31T19:07:00.926Z", 5871, 231],
  [1603, "2026-08-31T19:07:00.963Z", 5871, 231],
  [1603, "2026-09-08T15:36:05.024Z", 6476, 248],
  [1603, "2026-09-08T15:36:05.060Z", 6476, 248],
  [1603, "2026-09-14T19:04:06.326Z", 6658, 253],
  [1603, "2026-09-14T19:04:06.373Z", 6658, 253],
  [1603, "2026-09-21T18:07:26.460Z", 18580, 341],
  [1603, "2026-09-21T18:07:26.500Z", 18580, 341],
  [1603, "2026-09-21T21:01:03.881Z", 18677, 341],
  [1603, "2026-09-21T21:01:03.921Z", 18677, 341],
  [1604, "2026-08-31T19:07:26.044Z", 1179, 79],
  [1604, "2026-08-31T19:07:26.073Z", 1179, 79],
  [1604, "2026-09-01T20:29:23.845Z", 1238, 85],
  [1604, "2026-09-01T20:29:23.876Z", 1238, 85],
  [1604, "2026-09-08T15:34:23.369Z", 1506, 99],
  [1604, "2026-09-08T15:34:23.400Z", 1506, 99],
  [1604, "2026-09-14T19:02:31.327Z", 1616, 99],
  [1604, "2026-09-14T19:02:31.364Z", 1616, 99],
  [1604, "2026-09-21T18:05:44.633Z", 1989, 103],
  [1604, "2026-09-21T18:05:44.663Z", 1989, 103],
  [1605, "2026-08-31T19:17:49.532Z", 452, 21],
  [1605, "2026-08-31T19:17:49.566Z", 452, 21],
  [1605, "2026-09-08T15:34:46.615Z", 534, 22],
  [1605, "2026-09-08T15:34:46.651Z", 534, 22],
  [1605, "2026-09-21T18:06:07.911Z", null, 35],
  [1605, "2026-09-21T18:06:07.944Z", null, 35],
  [1610, "2026-09-08T15:34:23.369Z", 2457, 302],
  [1610, "2026-09-08T15:34:23.400Z", 2457, 302],
  [1610, "2026-09-14T19:02:31.327Z", 3270, 384],
  [1610, "2026-09-14T19:02:31.364Z", 3270, 384],
  [1610, "2026-09-21T18:05:44.633Z", 4253, 446],
  [1610, "2026-09-21T18:05:44.663Z", 4253, 446],
  [1611, "2026-09-08T15:34:23.369Z", 2683, 249],
  [1611, "2026-09-08T15:34:23.400Z", 2683, 249],
  [1611, "2026-09-14T19:02:31.327Z", 2894, 257],
  [1611, "2026-09-14T19:02:31.364Z", 2894, 257],
  [1611, "2026-09-21T18:05:44.633Z", 3373, 268],
  [1611, "2026-09-21T18:05:44.663Z", 3373, 268],
  [1615, "2026-09-08T15:34:25.632Z", 1362, 48],
  [1615, "2026-09-08T15:34:25.662Z", 1362, 48],
  [1615, "2026-09-14T19:02:33.152Z", 1380, 49],
  [1615, "2026-09-14T19:02:33.271Z", 1380, 49],
  [1615, "2026-09-21T18:05:45.786Z", 1818, 59],
  [1615, "2026-09-21T18:05:45.815Z", 1818, 59],
  [1616, "2026-09-08T15:34:46.615Z", 1212, 67],
  [1616, "2026-09-08T15:34:46.651Z", 1212, 67],
  [1616, "2026-09-21T18:06:07.911Z", 3053, 125],
  [1616, "2026-09-21T18:06:07.944Z", 3053, 125],
  [1617, "2026-09-08T15:34:46.615Z", 283, 13],
  [1617, "2026-09-08T15:34:46.651Z", 283, 13],
  [1617, "2026-09-21T18:06:07.911Z", 1454, 55],
  [1617, "2026-09-21T18:06:07.944Z", 1454, 55],
  [1618, "2026-09-08T15:34:46.615Z", null, 29],
  [1618, "2026-09-08T15:34:46.651Z", null, 29],
  [1618, "2026-09-21T18:06:07.911Z", null, 29],
  [1618, "2026-09-21T18:06:07.944Z", null, 29],
  [1619, "2026-09-08T15:34:46.615Z", 1827, 30],
  [1619, "2026-09-08T15:34:46.651Z", 1827, 30],
  [1619, "2026-09-21T18:06:07.911Z", 22431, 30],
  [1619, "2026-09-21T18:06:07.944Z", 22431, 30],
  [1621, "2026-09-08T15:36:05.024Z", 8269, 443],
  [1621, "2026-09-08T15:36:05.060Z", 8269, 443],
  [1621, "2026-09-14T19:04:06.326Z", 9229, 492],
  [1621, "2026-09-14T19:04:06.373Z", 9229, 492],
  [1621, "2026-09-21T18:07:26.460Z", 28576, 967],
  [1621, "2026-09-21T18:07:26.500Z", 28576, 967],
  [1621, "2026-09-21T21:01:03.881Z", 28712, 971],
  [1621, "2026-09-21T21:01:03.921Z", 28712, 971],
  [1630, "2026-09-14T19:02:31.327Z", 1268, 72],
  [1630, "2026-09-14T19:02:31.364Z", 1268, 72],
  [1630, "2026-09-21T18:05:44.633Z", 2315, 86],
  [1630, "2026-09-21T18:05:44.663Z", 2315, 86],
  [1631, "2026-09-14T19:03:04.477Z", 172, 14],
  [1631, "2026-09-14T19:03:04.515Z", 172, 14],
  [1631, "2026-09-21T18:06:07.911Z", 492630, null],
  [1631, "2026-09-21T18:06:07.944Z", 492630, null],
  [1632, "2026-09-14T19:03:04.477Z", 479, 38],
  [1632, "2026-09-14T19:03:04.515Z", 479, 38],
  [1632, "2026-09-21T18:06:07.911Z", 11417, 523],
  [1632, "2026-09-21T18:06:07.944Z", 11417, 523],
  [1633, "2026-09-14T19:03:04.477Z", 184, 4],
  [1633, "2026-09-14T19:03:04.515Z", 184, 4],
  [1633, "2026-09-21T18:06:07.911Z", 1492, 14],
  [1633, "2026-09-21T18:06:07.944Z", 1492, 14],
  [1634, "2026-09-14T19:03:04.477Z", 884, 21],
  [1634, "2026-09-14T19:03:04.515Z", 884, 21],
  [1634, "2026-09-21T18:06:07.911Z", 2340, 16],
  [1634, "2026-09-21T18:06:07.944Z", 2340, 16],
  [1637, "2026-09-14T19:04:06.326Z", 3460, 119],
  [1637, "2026-09-14T19:04:06.373Z", 3460, 119],
  [1637, "2026-09-21T18:07:26.460Z", 24955, 311],
  [1637, "2026-09-21T18:07:26.500Z", 24955, 311],
  [1637, "2026-09-21T21:01:03.881Z", 25093, 312],
  [1637, "2026-09-21T21:01:03.921Z", 25093, 312],
  [1638, "2026-09-14T19:04:06.326Z", null, 80],
  [1638, "2026-09-14T19:04:06.373Z", null, 80],
  [1638, "2026-09-21T18:07:26.460Z", null, 97],
  [1638, "2026-09-21T18:07:26.500Z", null, 97],
  [1638, "2026-09-21T21:01:03.881Z", null, 98],
  [1638, "2026-09-21T21:01:03.921Z", null, 98],
  [1644, "2026-09-21T18:05:44.633Z", 69274, 7536],
  [1644, "2026-09-21T18:05:44.663Z", 69274, 7536],
  [1645, "2026-09-21T18:05:45.786Z", 426, 14],
  [1645, "2026-09-21T18:05:45.815Z", 426, 14],
  [1646, "2026-09-21T18:05:45.786Z", 627007, 9600],
  [1646, "2026-09-21T18:05:45.815Z", 627007, 9600],
  [1647, "2026-09-21T18:06:07.911Z", 84278, null],
  [1647, "2026-09-21T18:06:07.944Z", 84278, null],
  [1648, "2026-09-21T18:06:07.911Z", 154657, null],
  [1648, "2026-09-21T18:06:07.944Z", 154657, null],
  [1649, "2026-09-21T18:06:07.911Z", null, 21],
  [1649, "2026-09-21T18:06:07.944Z", null, 21],
  [1650, "2026-09-21T18:07:26.460Z", null, 81],
  [1650, "2026-09-21T18:07:26.500Z", null, 81],
  [1650, "2026-09-21T21:01:03.881Z", null, 82],
  [1650, "2026-09-21T21:01:03.921Z", null, 82],
  [1651, "2026-09-21T21:01:03.881Z", 4221780, 198743],
  [1651, "2026-09-21T21:01:03.921Z", 4221780, 198743],
  [1652, "2026-09-21T21:01:03.881Z", 176841, 15376],
  [1652, "2026-09-21T21:01:03.921Z", 176841, 15376],
  [1653, "2026-09-21T21:01:03.881Z", 13202, 73],
  [1653, "2026-09-21T21:01:03.921Z", 13202, 73],
  [1654, "2026-09-21T21:01:03.881Z", 18747, 463],
  [1654, "2026-09-21T21:01:03.921Z", 18747, 463],
];

function uploads() {
  const by = new Map();
  for (const [i, c, v, l] of FX_POINTS) {
    if (!by.has(i)) by.set(i, []);
    by.get(i).push({ capturedAt: c, views: v, likes: l });
  }
  return FX_POSTS.map(([id, platform, basePlatform, postType, url, publishedAt]) => ({
    id, platform, basePlatform, postType, url, publishedAt, points: by.get(id) || [],
  }));
}
const ALL = uploads();
const AS_OF = '2026-09-21';
const perf = (id) => postPerformance(ALL.find((u) => u.id === id), ALL, { asOf: AS_OF });
const VOICE = [1631, 1651, 1646, 1644];

// ── publish precision ──────────────────────────────────────────────────────

test('u14 precision: day-only and estimated dates are never given a time', () => {
  assert.deepEqual(publishInfo('2026-09-14'), { day: '2026-09-14', ms: null, precision: 'day' });
  assert.equal(publishInfo('2026-09-14T00:00:00.000Z').precision, 'day');
  // Facebook's stored Central midnight (CDT and CST).
  assert.deepEqual(publishInfo('2026-09-14T05:00:00.000Z'), { day: '2026-09-14', ms: null, precision: 'day' });
  assert.deepEqual(publishInfo('2026-01-14T06:00:00.000Z'), { day: '2026-01-14', ms: null, precision: 'day' });
  // Worked back from "5d": the millisecond fraction of the scraper's clock.
  const est = publishInfo('2026-09-16T18:05:44.043Z');
  assert.equal(est.precision, 'estimated');
  assert.equal(est.day, '2026-09-16');
  const exact = publishInfo('2026-09-15T18:06:30.000Z');
  assert.equal(exact.precision, 'exact');
  assert.equal(exact.day, '2026-09-15');
  // A late-evening UTC time falls on the previous Central day.
  assert.equal(publishInfo('2026-09-16T03:01:11Z').day, '2026-09-15');
  assert.equal(publishInfo(null), null);
  assert.equal(publishInfo('not a date'), null);
});

test('u14 age: whole Central days for an imprecise date, never hours', () => {
  const day = publishInfo('2026-09-14T05:00:00.000Z');
  assert.deepEqual(ageAt(day, '2026-09-21T18:06:07.000Z'), { days: 7, whole: true, precision: 'day' });
  assert.equal(ageWords(ageAt(day, '2026-09-21T18:06:07.000Z')), 'at 7 days');
  // Captured the day it was published: no invented "14 hours old".
  const first = ageAt(day, '2026-09-14T19:03:04.000Z');
  assert.equal(first.days, 0);
  assert.equal(ageWords(first), 'on its first day');
  assert.doesNotMatch(ageWords(first), /hour/);
  const exact = ageAt(publishInfo('2026-09-15T18:06:30.000Z'), '2026-09-16T08:06:30.000Z');
  assert.equal(ageWords(exact), 'at 14 hours');
  // A capture before the publish day is no age at all.
  assert.equal(ageAt(day, '2026-09-12T12:00:00.000Z'), null);
});

// ── type and metric ────────────────────────────────────────────────────────

test('u14 metric: views where reported, labelled likes where not, none for a release', () => {
  assert.equal(metricFor({ basePlatform: 'facebook', postType: 'video' }).key, 'views');
  assert.equal(metricFor({ basePlatform: 'instagram', postType: 'reel' }).key, 'views');
  const photo = metricFor({ basePlatform: 'instagram', postType: 'image' });
  assert.equal(photo.key, 'likes');
  assert.equal(photo.label, "likes (Instagram doesn't report views for photos)");
  assert.equal(metricFor({ basePlatform: 'facebook', postType: 'post' }).key, 'likes');
  assert.equal(metricFor({ basePlatform: 'spotify', postType: 'track' }), null);
  // HARD-017: an Instagram 'video' with a /reel/ permalink is a reel.
  assert.equal(categoryOf({ basePlatform: 'instagram', postType: 'video', url: 'https://www.instagram.com/reel/X/' }), 'reel');
  assert.equal(categoryOf({ basePlatform: 'youtube', postType: 'short' }), 'reel');
});

// ── the rule, on synthetic peers ───────────────────────────────────────────

function peer(id, day, points, extra = {}) {
  return { id, platform: 'facebook', basePlatform: 'facebook', postType: 'video', publishedAt: day + 'T15:00:00Z', points, ...extra };
}
function pt(day, views, likes = null) {
  return { capturedAt: day + 'T15:00:00Z', views, likes };
}

test('u14 rule: same age wins with 5 peers; its base is printed next to the multiple', () => {
  const target = peer(1, '2026-09-10', [pt('2026-09-17', 10000)]); // 7 days
  const dd = (n) => String(n).padStart(2, '0');
  const peers = [2, 3, 4, 5, 6].map((id, i) => peer(id, `2026-08-${dd(i + 1)}`, [
    pt(`2026-08-${dd(i + 8)}`, 100 * (i + 1)), // 7 days: 100…500
    pt('2026-09-17', 90000), // latest, far older: must not be the same-age value
  ]));
  const r = postPerformance(target, [target, ...peers]);
  assert.equal(r.basis, BASIS.SAME_AGE);
  assert.equal(r.baseline.median, 300);
  assert.equal(r.baseline.n, 5);
  assert.equal(r.ratio, 10000 / 300);
  assert.deepEqual(r.baseline.window, { from: '2026-06-12', to: '2026-09-09', days: 90 });
  // 2026-09-25 optimize-16 w1a (fix round): the chip is the multiplier only
  // (DESIGN-1.6 line 802, "357×"); the spoken form moved to badge.words.
  assert.equal(r.words.badge.text, '33×');
  assert.equal(r.words.badge.words, '33× usual');
  assert.equal(r.words.badge.muted, false);
  assert.equal(r.words.display, '33× usual (usual ≈ 300 views at 7 days)');
  assert.match(r.words.basisText, /^Median of 5 Facebook videos published Jun 12\u2009–\u2009Sep 9, each read at 7 days old\.$/);
});

test('u14 rule: too few same-age peers → "ages differ", muted with ≈, never same-age', () => {
  const target = peer(1, '2026-09-10', [pt('2026-09-17', 10000)]);
  // Five peers whose only capture is weeks old: no same-age value.
  const peers = [2, 3, 4, 5, 6].map((id, i) => peer(id, `2026-07-0${i + 1}`, [pt('2026-09-15', 1000 * (i + 1))]));
  const r = postPerformance(target, [target, ...peers]);
  assert.equal(r.basis, BASIS.AGES_DIFFER);
  assert.equal(r.baseline.median, 3000);
  assert.equal(r.words.badge.muted, true);
  assert.equal(r.words.badge.label, 'ages differ');
  assert.match(r.words.badge.text, /^≈\u2009/);
  assert.match(r.words.usual, /ages differ$/);
  assert.doesNotMatch(r.words.display, /same age|at \d+ days/);
  assert.equal(r.baseline.ageRange, undefined);
});

test('u14 rule: no baseline hides the badge and says why', () => {
  const target = peer(1, '2026-09-10', [pt('2026-09-17', 10000)]);
  const peers = [2, 3].map((id) => peer(id, '2026-08-01', [pt('2026-08-08', 500)]));
  const r = postPerformance(target, [target, ...peers]);
  assert.equal(r.basis, BASIS.NONE);
  assert.equal(r.ratio, null);
  assert.equal(r.words.badge, null);
  assert.equal(r.reason, 'too_few_peers');
  assert.match(r.reasonText, /only 2 earlier Facebook videos on this account .* \(5 needed\)/);
  const none = postPerformance(peer(9, '2026-09-10', [pt('2026-09-17', 0)]), []);
  assert.equal(none.reason, 'no_figure', 'a stored 0 views is a failed read, not a figure');
});

test('u14 rule: peers are the same connection and category, inside the window, read no later than the figure', () => {
  const target = peer(1, '2026-09-10', [pt('2026-09-17', 10000)]);
  const good = [2, 3, 4, 5, 6].map((id) => peer(id, '2026-08-01', [pt('2026-08-08', 200)]));
  const noise = [
    peer(20, '2026-08-01', [pt('2026-08-08', 1)], { platform: 'facebook_2' }), // another page
    peer(21, '2026-08-01', [pt('2026-08-08', 1)], { postType: 'reel' }), // another category
    peer(22, '2026-05-01', [pt('2026-05-08', 1)]), // before the window
    peer(23, '2026-09-10', [pt('2026-09-17', 1)]), // same day as the target
    peer(24, '2026-08-01', [pt('2026-08-08', 0)]), // 0 views: not a peer
    peer(25, '2026-09-08', [pt('2026-09-15', 1), pt('2026-09-18', 1)], { deletedAt: '2026-09-19' }),
  ];
  const r = postPerformance(target, [target, ...good, ...noise]);
  assert.equal(r.basis, BASIS.SAME_AGE);
  assert.deepEqual(r.baseline.peerIds.slice().sort((a, b) => a - b), [2, 3, 4, 5, 6]);
  // asOf before the figure: the figure itself moves back, never forward.
  const early = postPerformance(peer(1, '2026-09-10', [pt('2026-09-12', 50), pt('2026-09-17', 10000)]), good, { asOf: '2026-09-13' });
  assert.equal(early.figure.value, 50);
});

test('u14 rule: a day-only date widens the age window by one day, per §4.6', () => {
  const peers = [2, 3, 4, 5, 6].map((id) => peer(id, '2026-08-01', [pt('2026-08-11', 300)])); // 10 days old
  const exact = peer(1, '2026-09-10', [pt('2026-09-17', 9000)]); // 7 days: ±2.45 → 4.55–9.45
  assert.equal(postPerformance(exact, peers).basis, BASIS.AGES_DIFFER);
  const dayOnly = { ...exact, publishedAt: '2026-09-10T05:00:00.000Z' }; // ±3.45 → up to 10.45
  const r = postPerformance(dayOnly, peers);
  assert.equal(r.basis, BASIS.SAME_AGE);
  assert.equal(r.words.usual, 'usual ≈ 300 views at 7 days');
});

test('u14 ranking: every same-age ratio outranks every ages-differ ratio; best is same-age only', () => {
  const sa = { postId: 1, basis: BASIS.SAME_AGE, ratio: 1.2 };
  const ad = { postId: 2, basis: BASIS.AGES_DIFFER, ratio: 220 };
  const no = { postId: 3, basis: BASIS.NONE, ratio: null };
  assert.deepEqual([no, ad, sa].sort(compareByUsual).map((r) => r.postId), [1, 2, 3]);
  assert.equal(bestOf([ad, no]), null);
  assert.equal(bestOf([ad, sa]).postId, 1);
  assert.equal(needsAttention([no]), null, 'unknown, never "fine"');
  assert.equal(needsAttention([{ basis: BASIS.SAME_AGE, ratio: 0.4 }]), true);
  assert.equal(needsAttention([{ basis: BASIS.SAME_AGE, ratio: 0.4 }, { basis: BASIS.AGES_DIFFER, ratio: 3 }]), true);
});

test('u14 ratio text mirrors passport-format fmtRatio', async () => {
  const { fmtRatio } = await import('../renderer/social/lib/passport-format.js');
  for (const r of [0, 0.08, 0.25, 0.3, 0.34, 0.47, 0.91, 1, 1.26, 3, 9.27, 34.55, 217.49, 485.11, 1234.5]) {
    assert.equal(ratioText(r), fmtRatio(r), String(r));
  }
});

// ── real fixture: the Voice creative ───────────────────────────────────────

test('u14 real: Instagram Voice reel (4,221,780 views) is ≈ 217× its reels, ages differ', () => {
  const r = perf(1651);
  assert.equal(r.figure.value, 4221780);
  assert.equal(r.figure.date, '2026-09-21');
  assert.equal(r.basis, BASIS.AGES_DIFFER, 'only 4 reels have a reading near 6 days old');
  assert.equal(r.baseline.median, 19411);
  assert.equal(r.baseline.n, 9);
  assert.deepEqual(r.baseline.window, { from: '2026-06-17', to: '2026-09-14', days: 90 });
  assert.equal(Number(r.ratio.toFixed(1)), 217.5);
  // 2026-09-25 optimize-16 w1ai-a: ruling (b), whole numbers under 1,000
  // (217.49 → "217×", was the two-significant-figure "220×").
  assert.equal(r.words.display, '≈ 217× usual (usual ≈ 19,411 views, ages differ)');
  assert.equal(r.words.badge.muted, true);
});

test('u14 real: Facebook Voice upload is same-age; its day-only date stays a day', () => {
  const r = perf(1631);
  assert.equal(r.publish.precision, 'day');
  assert.equal(r.figure.value, 492630);
  assert.deepEqual(r.figure.age, { days: 7, whole: true, precision: 'day' });
  assert.equal(r.basis, BASIS.SAME_AGE);
  assert.equal(r.baseline.n, 8);
  assert.equal(r.baseline.median, 1015.5);
  assert.deepEqual(r.baseline.window, { from: '2026-06-16', to: '2026-09-13', days: 90 });
  // 2026-09-25 optimize-16 w1ai-a: ruling (a) keeps the ±1 day for day-only
  // dates (485.1×, not the mock's 357×) and ruling (b) prints it whole
  // ("485×", was the two-significant-figure "490×").
  assert.equal(r.words.display, '485× usual (usual ≈ 1,016 views at 7 days)');
  assert.equal(r.words.compact, '485× · 8 videos, same age');
  // Its first capture was on the publish day: no invented hours.
  const first = ageAt(r.publish, '2026-09-14T19:03:04.000Z');
  assert.equal(ageWords(first), 'on its first day');
});

// 2026-09-25 optimize-16 w1ai-a: orchestrator ruling (c) — the lead upload
// (whose figures head the card: the largest single-platform figure, Instagram
// 4,221,780 views) and "best vs usual" (the highest same-age ratio, Facebook)
// are two fields. It used to lead with Facebook as the earliest published.
test('u14 real: the Voice group leads with Instagram (largest figure); best vs usual is Facebook, same age', () => {
  const results = VOICE.map(perf);
  const g = groupPerformance(results);
  assert.equal(g.lead.postId, 1651);
  assert.equal(g.lead.figure.value, 4221780);
  assert.equal(g.badge.text, '≈ 217×', 'the badge is the lead\'s own ratio');
  assert.equal(g.badge.label, 'ages differ');
  assert.deepEqual(g.leadBadge, g.badge);
  assert.equal(g.best.postId, 1631, 'best = the highest SAME-AGE ratio');
  assert.equal(g.best.basis, BASIS.SAME_AGE);
  assert.equal(g.bestBadge.text, '485×');
  assert.equal(g.bestText, 'best: Facebook 485×');
  assert.equal(g.first.postId, 1631, 'Facebook went up first (day-only Sep 14)');
  assert.equal(g.uploads[0].postId, 1651, 'the lead is listed first');
  assert.equal(g.needsAttention, false);
  const order = results.slice().sort(compareByUsual).map((r) => r.postId);
  assert.deepEqual(order, [1631, 1644, 1651, 1646]);
  // YouTube 1646 has no Shorts on its own channel in the window: no badge.
  const yt = results.find((r) => r.postId === 1646);
  assert.equal(yt.basis, BASIS.NONE);
  assert.equal(yt.words.badge, null);
  // Each ratio has its own base: nothing is added across platforms.
  for (const r of results.filter((x) => x.ratio != null)) assert.equal(r.ratio, r.figure.value / r.baseline.median);
});

test('u14 real: a lead without the best ratio names the best upload', () => {
  // Leave Facebook out: TikTok (same age) is best, Instagram (Sep 15) leads.
  const g = groupPerformance([perf(1651), perf(1646), perf(1644)]);
  assert.equal(g.lead.postId, 1651);
  assert.equal(g.badge.label, 'ages differ');
  assert.equal(g.best.postId, 1644);
  assert.equal(g.bestText, 'best: TikTok 35×');
});

test('u14 real: an Instagram photo is compared on likes, labelled', () => {
  const r = perf(1650);
  assert.equal(r.metric.key, 'likes');
  assert.equal(r.words.metricLabel, "likes (Instagram doesn't report views for photos)");
  assert.equal(r.figure.value, 82);
  assert.match(r.words.usual, /likes, ages differ$/);
});

test('u14 real: estimated Facebook dates ("5d") count whole days', () => {
  const r = perf(1648);
  assert.equal(r.publish.precision, 'estimated');
  assert.deepEqual(r.figure.age, { days: 5, whole: true, precision: 'estimated' });
  assert.equal(r.basis, BASIS.SAME_AGE);
  assert.match(r.words.usual, /at 5 days$/);
});

// ── the loader, on the clone itself (skipped where the clone is absent) ──────

const { CLONE_DB } = require('./_clone-fixture.cjs');
const CLONE = process.env.SA_W05_CLONE_DB || CLONE_DB;

test('u14 clone: loadPostPerformance reads the same answers as the fixture', {
  skip: fs.existsSync(CLONE) ? false : 'the read-only clone is not on this machine',
}, () => {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(CLONE, { readOnly: true });
  try {
    const ids = [...VOICE, 1632, 1647, 1648, 1650, 1652];
    const vm = loadPostPerformance(db, 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7', { postIds: ids, asOf: AS_OF });
    assert.equal(vm.ok, true);
    assert.equal(vm.results.length, ids.length);
    for (const live of vm.results) {
      const fx = perf(live.postId);
      assert.equal(live.basis, fx.basis, String(live.postId));
      assert.equal(live.ratio, fx.ratio, String(live.postId));
      assert.deepEqual(live.words, fx.words, String(live.postId));
    }
  } finally {
    db.close();
  }
});

test('u14 loader: honest empty without a db', () => {
  const vm = loadPostPerformance(null, 'x');
  assert.equal(vm.ok, false);
  assert.deepEqual(vm.results, []);
  assert.equal(vm.rule, PERF_RULE);
});
