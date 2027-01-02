//! Fuse independently admitted rankings. Fixed channel depth is independent
//! of offset/limit. Tail order and total counts survive diversification.
use std::collections::{HashMap, HashSet};
pub const K: usize = 64;
pub struct Rank<'a> {
    pub pinned: bool,
    pub lexical: f64,
    pub dense: f64,
    pub source: &'a str,
    pub text: &'a str,
}
// Input is already in the stable fallback order. Dual-channel candidates
// are represented once, with both ranks. MMR uses binary overlap of the
// exact evidence and source features so corroborating hits remain pageable.
pub fn order(rows: &[Rank<'_>]) -> Vec<usize> {
    let mut base = (0..rows.len()).collect::<Vec<_>>();
    if !rows.iter().any(|r| r.dense > 0.) {
        return base;
    }
    let mut scores = HashMap::<usize, f64>::new();
    for dense in [false, true] {
        let value = |i: usize| {
            if dense {
                rows[i].dense
            } else {
                rows[i].lexical
            }
        };
        let mut list = base
            .iter()
            .copied()
            .filter(|&i| value(i) > 0.)
            .collect::<Vec<_>>();
        list.sort_by(|&a, &b| value(b).total_cmp(&value(a)));
        for (rank, i) in list.into_iter().take(K).enumerate() {
            *scores.entry(i).or_default() += 61. / (61. + rank as f64);
        }
    }
    let mut out = Vec::new();
    let mut sources = HashSet::new();
    let mut texts = HashSet::new();
    base.retain(|&i| {
        if rows[i].pinned {
            out.push(i);
            scores.remove(&i);
            false
        } else {
            true
        }
    });
    let mut used = HashSet::new();
    while !scores.is_empty() {
        let relevance = |i: usize| {
            let row = &rows[i];
            let penalty = if !row.text.is_empty() && texts.contains(row.text) {
                0.6
            } else if !row.source.is_empty() && sources.contains(row.source) {
                0.08
            } else {
                0.
            };
            scores[&i] - penalty
        };
        let i = *scores
            .keys()
            .max_by(|&&a, &&b| relevance(a).total_cmp(&relevance(b)).then(b.cmp(&a)))
            .unwrap();
        scores.remove(&i);
        used.insert(i);
        out.push(i);
        texts.insert(rows[i].text);
        sources.insert(rows[i].source);
    }
    out.extend(base.into_iter().filter(|i| !used.contains(i)));
    out
}
#[test]
fn keeps_exact_and_diversifies_without_dropping_evidence() {
    let r = |p, l, d, s, t| Rank {
        pinned: p,
        lexical: l,
        dense: d,
        source: s,
        text: t,
    };
    let rows = [
        r(true, 1., 0., "x", "id"),
        r(false, 4., 0.9, "a", "same"),
        r(false, 3., 0., "a", "same"),
        r(false, 0., 0.8, "b", "different"),
    ];
    assert_eq!(order(&rows), [0, 1, 3, 2]);
}
