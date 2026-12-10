// Links a character's talents to Wowhead's WoW: Forever talent calculator.
//
// The addon records which talent nodes have points ("node:rank:definition,
// ..."). Wowhead's link lists the points in each talent of each tree, in its
// own order (row, then column), after a short code naming the talent layout:
//   https://www.wowhead.com/forever/talent-calc/warlock/vgakgd25-1-003
//
// TREES is that order, read from Wowhead's calculator: per class, three trees
// of "<node id in base 36><maximum rank>". It has to be refreshed when a game
// patch changes the talent trees (Wowhead then issues a new layout code and
// still understands links made with an older one).

const LAYOUT = "vgakgd";

const TREES =
  "1:29ra3,29r95,29r83,29r72,29r63,29r42,29r31,29r23,29r11,29r03,29qz2,2da42,29qx1,29qw5,2dje2,29qu3,29qt1/29qq5,29qr5,2djd5,29qp5,29r53,29qn1,29qm3,29qj5,29ql5,2fok1,29qk2,29ru2,29qf1,2fmp2,29qe2,29rt2,29qg3,29qi1/29rq2,29rs5,2fmq5,29rr5,29rl3,29ro3,29rm1,29rn2,29rj3,2djc3,29rk3,29ri1,29rf2,29rg2,29rh1,29rd3,29re5,29rb1" +
  "|2:299z5,2foe5,299x3,2djr2,299y5,299r2,299p1,299t5,29k82,299o2,2djt2,299u1,2djs2,299n1,2fof2,299l5,299k1/299w5,29i25,29ie3,29id2,29i82,29i11,29i93,2dju2,29i65,2djy1,29ia3,29ic5,29if2,29i41,29i35,2djz3,2djv1/29kb5,29ka5,29k92,29k73,29k53,29k63,299v2,29k01,29k32,29k22,29k41,29k13,2fod2,29jy1,29jx3,2dk25,29jw1" +
  "|3:28zk5,29005,28zz2,28zy3,28zw2,28zx2,28zu1,28zt5,28zs2,28zr5,28zq1,28zp2,28zo1,28zn2,28zm5,28zl1/29113,29105,290z5,2djq3,290x5,290w5,290t2,290u5,290v1,290s1,290q5,290n2,290p3,290o1,290m5,290l1/290k5,290j5,290i5,290h2,290g5,290e3,290f2,290b3,290a1,290c2,2djh5,290d1,29072,29092,2djg2,29051,2djf5,29081" +
  "|4:29la3,29kr2,29kq5,29kp3,29kl2,29l73,29ko2,29km1,29kk2,29ki5,29kj1,29kh5,2foh5,29kg1,29kf2,29ke3,29kd1/29kc3,29l92,2fhy5,29kn3,29l63,29l53,29l02,29l42,29l31,29lr2,29l12,2bes1,29ku2,29ky3,2foj2,29kw1,29kv5,29l85,29ks1/29lj3,29lt3,29ls5,29ld2,29lo3,29lh3,29lp2,29ln3,29lb1,29lk3,29ll2,29lm1,2djn2,29lf2,29le1,29lg1,29li5,2djm1" +
  "|5:2dj95,29oa2,29o95,29o83,2dj83,29nx5,29o52,29o23,29o41,29o63,29o33,29o13,29ny2,29nz1,29nu1,29nv5,29o03,29nw1/29or3,29oq3,2djb5,29oo5,29on5,29om1,29ol3,29ok3,29oj2,29oi3,29oh2,29og1,29of2,29oe1,29od5,29oc3,29ob1/2dj75,29ns5,29nt5,29nr5,29nq2,29np2,29no2,29nm1,29nl2,29nj5,29ng1,29nh3,29nk1,29nf2,2dja2,29ne5,29nd1" +
  "|7:28ud5,28uc5,28u93,28u75,28ub3,28ua3,28u81,28u53,28u42,28u33,28u21,28u12,28u01,28tz3,28u65,28ty1/28tx2,28tt5,28tw5,28tu2,28tv3,28tr3,28tq3,28tp1,28to3,28tm5,28tn5,28tj1,28ts2,28tl1,28tk2,28ti2,28th5,28tg1/28tf5,28t55,28ta3,28tc3,28tb5,28td2,28t73,28t93,28t81,28te5,28t65,28t41,28t33,28t21,28t15,28t01" +
  "|8:29nb2,29n95,29my3,29n82,29n72,29n65,29n52,29n42,29n33,29n21,29n12,29n02,29mz3,2fob1,29mx1,29mw5,29mv3,29mu1/29ms5,29mr5,29mq5,29mp2,29mo3,29ml3,29mn3,29mm1,29mt2,29mk3,29mj2,29mi1,29mh3,29mg3,29mf1,29me3,29md1/29mc2,29mb5,29ma3,29m95,29m63,29m72,29m83,29m43,29m33,29lz1,29m22,29m11,29m03,29lx3,29ly1,29lw2,29lv5,29lu1" +
  "|9:29q92,29qd5,29qc5,29qb2,29qa2,29q83,29q72,29q63,29q41,29q53,2djw5,29q22,29q11,29q01,29pz3,29py5,29px1/29pt2,29pw3,29pv5,29pu5,29pq2,29ps3,29pr3,29pn2,29pp3,29po1,29pm2,29pl2,29pj1,29pk3,29pi3,29pg1,29ph3,29pf5,29pe1/29p52,29pd5,29pc5,29p95,29pb3,29pa5,29p75,29p81,29p63,29p33,29p41,29p22,29p01,29p13,29oz5,29oy1" +
  "|11:28yj5,28yk5,28yl3,28yr2,28yn2,28yp2,28ym3,28yo1,28yq1,28ys5,28yt2,2dj02,28yu1,28yv3,28yw5,28yx1/28yy5,28yz5,28z32,28z03,28z12,28z23,28z53,28z82,28z41,28z62,28zc3,28z91,28zb1,28z72,28zf1,28za2,28zd5,28ze5,28zg1,2fmj1/28zh5,28zi5,28yi5,28yg3,28yf3,28yd3,28yc5,28ye1,28yb5,28ya3,28y81,28yh1,28y73,28y52,28y95,28y61";

/** For tests: the table exactly as copied from Wowhead. */
export const TALENT_TABLE = TREES;

const CLASSES: Record<string, { id: number; slug: string }> = {
  WARRIOR: { id: 1, slug: "warrior" },
  PALADIN: { id: 2, slug: "paladin" },
  HUNTER: { id: 3, slug: "hunter" },
  ROGUE: { id: 4, slug: "rogue" },
  PRIEST: { id: 5, slug: "priest" },
  SHAMAN: { id: 7, slug: "shaman" },
  MAGE: { id: 8, slug: "mage" },
  WARLOCK: { id: 9, slug: "warlock" },
  DRUID: { id: 11, slug: "druid" },
};

interface Talent {
  node: number;
  max: number;
}
let parsed: Map<number, Talent[][]> | null = null;
function trees(classId: number): Talent[][] | undefined {
  if (!parsed) {
    parsed = new Map();
    for (const part of TREES.split("|")) {
      const [id, body] = part.split(":");
      parsed.set(
        Number(id),
        body.split("/").map((tree) => tree.split(",").map((t) => ({ node: parseInt(t.slice(0, -1), 36), max: Number(t.slice(-1)) }))),
      );
    }
  }
  return parsed.get(classId);
}

export interface TalentBuild {
  /** Points spent in each of the three trees, e.g. [25, 1, 3]. */
  points: number[];
  url: string;
}

/**
 * `nodes` is the addon's "node:rank:definition,..." list. Returns null when
 * the class is unknown or none of the nodes is a talent we know.
 */
export function talentBuild(classFile: string | null | undefined, nodes: string | null | undefined): TalentBuild | null {
  const cls = classFile ? CLASSES[classFile.toUpperCase()] : undefined;
  const layout = cls && trees(cls.id);
  if (!cls || !layout || !nodes) return null;
  const ranks = new Map<number, number>();
  for (const entry of nodes.split(",")) {
    const [node, rank] = entry.split(":").map(Number);
    if (node > 0 && rank > 0) ranks.set(node, rank);
  }
  const points: number[] = [];
  const digits = layout.map((tree) => {
    let sum = 0;
    const out = tree.map((t) => {
      const rank = Math.min(ranks.get(t.node) ?? 0, t.max);
      sum += rank;
      return rank;
    });
    points.push(sum);
    return out.join("").replace(/0+$/, "");
  });
  if (!points.some((p) => p > 0)) return null;
  const code = digits.join("-").replace(/-+$/, "");
  return { points, url: `https://www.wowhead.com/forever/talent-calc/${cls.slug}/${LAYOUT}${code}` };
}
