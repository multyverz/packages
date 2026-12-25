// Zero-allocation scalar squared-distance check using strict IEEE-754 +, -, *, / arithmetic.
function pointSegmentDistSq(px, py, pz, ax, ay, az, bx, by, bz) {
  const vx = bx - ax,
    vy = by - ay,
    vz = bz - az
  const ux = px - ax,
    uy = py - ay,
    uz = pz - az
  const vv = vx * vx + vy * vy + vz * vz
  const t = vv > 0 ? Math.max(0, Math.min(1, (ux * vx + uy * vy + uz * vz) / vv)) : 0
  const dx = px - (ax + vx * t),
    dy = py - (ay + vy * t),
    dz = pz - (az + vz * t)
  return dx * dx + dy * dy + dz * dz
}

const SWEEP_STEPS = Object.freeze([0, 0.25, 0.5, 0.75, 1])

// Each frame contains two fists, head, upper torso and pelvis in local metres, facing +Z.
export function skeletalContact(tracks, { headRadius = 0.205, bodyRadius = 0.276 } = {}) {
  if (![headRadius, bodyRadius].every((r) => Number.isFinite(r) && r > 0))
    throw new RangeError('Invalid collision radii')
  if (!tracks || typeof tracks !== 'object') throw new TypeError('Invalid bone tracks')

  const headRadiusSq = headRadius * headRadius
  const bodyRadiusSq = bodyRadius * bodyRadius
  const frozenTracks = Object.create(null)

  for (const [key, track] of Object.entries(tracks)) {
    if (
      !Array.isArray(track) ||
      !track.length ||
      !track.every(
        (f) =>
          Array.isArray(f) &&
          f.length === 5 &&
          f.every((p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)),
      )
    )
      throw new TypeError('Invalid bone track ' + key)
    frozenTracks[key] = Object.freeze(
      track.map((f) => Object.freeze(f.map((p) => Object.freeze([p[0], p[1], p[2]])))),
    )
  }
  Object.freeze(frozenTracks)

  function getFrame(clip, frameIndex) {
    const frame = frozenTracks[clip]?.[frameIndex]
    if (!frame) throw new RangeError('Missing ' + clip + ' frame ' + frameIndex)
    return frame
  }

  // Pure scalar collision sweep: reads directly from frozen pose tuples with zero heap allocations.
  const detect = (prev, next, i, m) => {
    const j = 1 - i
    const signI = i ? -1 : 1
    const signJ = j ? -1 : 1

    const nextI = next[i]
    const prevI = prev[i]
    const endFrameI = getFrame(nextI.clip, nextI.frame)
    const endZi = nextI.x / 1000
    let startFrameI = endFrameI
    let startZi = endZi
    if (prevI.clip === nextI.clip) {
      startFrameI = getFrame(prevI.clip, prevI.frame)
      startZi = prevI.x / 1000
    } else if (nextI.frame === 1 && frozenTracks[nextI.clip]?.[0]) {
      startFrameI = frozenTracks[nextI.clip][0]
      startZi = prevI.x / 1000
    }

    const nextJ = next[j]
    const prevJ = prev[j]
    const endFrameJ = getFrame(nextJ.clip, nextJ.frame)
    const endZj = nextJ.x / 1000
    let startFrameJ = endFrameJ
    let startZj = endZj
    if (prevJ.clip === nextJ.clip) {
      startFrameJ = getFrame(prevJ.clip, prevJ.frame)
      startZj = prevJ.x / 1000
    } else if (nextJ.frame === 1 && frozenTracks[nextJ.clip]?.[0]) {
      startFrameJ = frozenTracks[nextJ.clip][0]
      startZj = prevJ.x / 1000
    }

    const fs = startFrameI[m.hand],
      fe = endFrameI[m.hand]
    const fSx = signI * fs[0],
      fSy = fs[1],
      fSz = startZi + signI * fs[2]
    const fDx = signI * fe[0] - fSx,
      fDy = fe[1] - fSy,
      fDz = endZi + signI * fe[2] - fSz

    const hs = startFrameJ[2],
      he = endFrameJ[2]
    const hSx = signJ * hs[0],
      hSy = hs[1],
      hSz = startZj + signJ * hs[2]
    const hDx = signJ * he[0] - hSx,
      hDy = he[1] - hSy,
      hDz = endZj + signJ * he[2] - hSz

    const cs = startFrameJ[3],
      ce = endFrameJ[3]
    const cSx = signJ * cs[0],
      cSy = cs[1],
      cSz = startZj + signJ * cs[2]
    const cDx = signJ * ce[0] - cSx,
      cDy = ce[1] - cSy,
      cDz = endZj + signJ * ce[2] - cSz

    const ls = startFrameJ[4],
      le = endFrameJ[4]
    const lSx = signJ * ls[0],
      lSy = ls[1],
      lSz = startZj + signJ * ls[2]
    const lDx = signJ * le[0] - lSx,
      lDy = le[1] - lSy,
      lDz = endZj + signJ * le[2] - lSz

    for (let k = 0; k < SWEEP_STEPS.length; k++) {
      const t = SWEEP_STEPS[k]
      const px = fSx + fDx * t,
        py = fSy + fDy * t,
        pz = fSz + fDz * t
      const hx = hSx + hDx * t,
        hy = hSy + hDy * t,
        hz = hSz + hDz * t
      if (pointSegmentDistSq(px, py, pz, hx, hy, hz, hx, hy, hz) < headRadiusSq) return 'HEAD'

      const cx = cSx + cDx * t,
        cy = cSy + cDy * t,
        cz = cSz + cDz * t
      const lx = lSx + lDx * t,
        ly = lSy + lDy * t,
        lz = lSz + lDz * t
      if (pointSegmentDistSq(px, py, pz, cx, cy, cz, lx, ly, lz) < bodyRadiusSq) return 'BODY'
    }
    return ''
  }

  detect.validateTracks = (movesTable, guardFrames) => {
    const guardTrack = frozenTracks.guard
    if (!guardTrack || guardTrack.length < guardFrames) {
      throw new RangeError('Missing or short guard track (need ' + guardFrames + ' frames)')
    }
    for (const [moveKey, moveSpec] of Object.entries(movesTable)) {
      const moveTrack = frozenTracks[moveKey]
      if (!moveTrack || moveTrack.length < moveSpec.duration) {
        throw new RangeError(
          'Missing or short bone track for move ' + moveKey + ' (need ' + moveSpec.duration + ' frames)',
        )
      }
    }
  }

  return detect
}
