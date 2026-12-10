//! ISO-8601 timestamps as transcripts write them (`2026-11-01T10:00:00.000Z`)
//! to epoch milliseconds, without a date-time dependency.

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    // Howard Hinnant's algorithm.
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn days_in_month(y: i64, m: i64) -> i64 {
    match m {
        2 if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

fn num(s: &[u8], from: usize, len: usize) -> Option<i64> {
    let part = s.get(from..from + len)?;
    let mut n = 0i64;
    for &b in part {
        if !b.is_ascii_digit() {
            return None;
        }
        n = n * 10 + (b - b'0') as i64;
    }
    Some(n)
}

/// `YYYY-MM-DDTHH:MM:SS[.fff…](Z|±HH:MM)` → epoch ms; None when unreadable.
pub fn parse_iso_ms(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 20
        || b[4] != b'-'
        || b[7] != b'-'
        || !(b[10] == b'T' || b[10] == b' ')
        || b[13] != b':'
        || b[16] != b':'
    {
        return None;
    }
    let (y, mo, d) = (num(b, 0, 4)?, num(b, 5, 2)?, num(b, 8, 2)?);
    let (h, mi, sec) = (num(b, 11, 2)?, num(b, 14, 2)?, num(b, 17, 2)?);
    if !(1..=12).contains(&mo) || d < 1 || d > days_in_month(y, mo) || h > 23 || mi > 59 || sec > 60 {
        return None;
    }
    let mut i = 19;
    let mut ms = 0i64;
    if b.get(i) == Some(&b'.') {
        i += 1;
        let mut digits = 0;
        while let Some(c) = b.get(i).filter(|c| c.is_ascii_digit()) {
            if digits < 3 {
                ms = ms * 10 + (c - b'0') as i64;
            }
            digits += 1;
            i += 1;
        }
        if digits == 0 {
            return None;
        }
        for _ in digits..3 {
            ms *= 10;
        }
    }
    let offset_min = match b.get(i) {
        Some(b'Z') | Some(b'z') if i + 1 == b.len() => 0,
        Some(&sign @ (b'+' | b'-')) if i + 6 == b.len() && b[i + 3] == b':' => {
            let (oh, om) = (num(b, i + 1, 2)?, num(b, i + 4, 2)?);
            if oh > 23 || om > 59 {
                return None;
            }
            let m = oh * 60 + om;
            if sign == b'+' {
                m
            } else {
                -m
            }
        }
        _ => return None,
    };
    let days = days_from_civil(y, mo, d);
    Some(((days * 24 + h) * 60 + mi - offset_min) * 60_000 + sec * 1000 + ms)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_transcript_shape() {
        assert_eq!(parse_iso_ms("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(parse_iso_ms("2026-11-01T10:00:00.123Z"), Some(1_793_527_200_123));
        assert_eq!(parse_iso_ms("2026-11-01T18:00:00+08:00"), Some(1_793_527_200_000));
        assert_eq!(parse_iso_ms("2026-11-01T10:00:00.5Z"), Some(1_793_527_200_500));
    }

    #[test]
    fn refuses_what_it_cannot_read() {
        assert_eq!(parse_iso_ms(""), None);
        assert_eq!(parse_iso_ms("yesterday"), None);
        assert_eq!(parse_iso_ms("2026-13-01T10:00:00Z"), None);
        assert_eq!(parse_iso_ms("2026-11-01T10:00:00"), None);
        // Wrong time separators, a day the month does not have, an offset
        // that is no offset.
        assert_eq!(parse_iso_ms("2026-11-01T10x00x00Z"), None);
        assert_eq!(parse_iso_ms("2026-02-30T10:00:00Z"), None);
        assert_eq!(parse_iso_ms("2026-04-31T10:00:00Z"), None);
        assert_eq!(parse_iso_ms("2026-11-01T10:00:00+00:99"), None);
        assert_eq!(parse_iso_ms("2026-11-01T10:00:00+24:00"), None);
        // Leap days are days.
        assert!(parse_iso_ms("2028-02-29T10:00:00Z").is_some());
        assert!(parse_iso_ms("2000-02-29T10:00:00Z").is_some());
        assert_eq!(parse_iso_ms("2100-02-29T10:00:00Z"), None);
    }
}
