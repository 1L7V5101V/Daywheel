from calendar import monthrange
from datetime import date, timedelta
import re
from fastapi import HTTPException
from sqlalchemy import select
from app.models import JournalEntry


def dates(start, end):
    return [(start + timedelta(days=i)).isoformat() for i in range((end-start).days+1)]


def metadata(row):
    return dict(id=row.id, name=row.name, icon=row.icon, color=row.color, archived=row.archived_at is not None)


def summary(start, end, today, items, counts):
    eligible = dates(start, min(end, today))
    hits = {item.id: {d for d in eligible if counts.get((item.id, d), 0) >= 1} for item in items}
    result = []
    for item in items:
        streak = longest = 0
        for day in eligible:
            streak = streak + 1 if day in hits[item.id] else 0
            longest = max(longest, streak)
        meta = metadata(item)
        meta['item_id'] = meta.pop('id')
        result.append(dict(**meta, recorded_days=len(hits[item.id]), ratio=len(hits[item.id])/len(eligible) if eligible else 0.0, longest_streak=longest))
    common = None
    if len(items) >= 2:
        days = len(set.intersection(*hits.values()))
        common = dict(days=days, ratio=days/len(eligible) if eligible else 0.0)
    return dict(elapsed_days=len(eligible), items=result, co_occurrence=common)


def statistics(svc, month=None, year=None, item_ids=()):
    calendar = svc.calendar()
    today = date.fromisoformat(calendar['server_today'])
    month = month if month is not None else calendar['server_today'][:7]
    year = year if year is not None else calendar['server_today'][:4]
    try:
        if not re.fullmatch(r'[0-9]{4}-[0-9]{2}', month) or not re.fullmatch(r'[0-9]{4}', year):
            raise ValueError()
        ms = date.fromisoformat(month+'-01')
        me = ms.replace(day=monthrange(ms.year, ms.month)[1])
        ys, ye = date(int(year), 1, 1), date(int(year), 12, 31)
    except ValueError:
        raise HTTPException(422, 'Expected valid month YYYY-MM and year YYYY')
    ids = list(dict.fromkeys(p.strip() for v in item_ids for p in v.split(',') if p.strip()))
    items = [svc.get(id) for id in ids]
    counts = {}
    if ids:
        rows = svc.db.scalars(select(JournalEntry).where(JournalEntry.user_id == svc.user_id,
            JournalEntry.item_id.in_(ids), JournalEntry.entry_date >= min(ms, ys).isoformat(),
            JournalEntry.entry_date <= max(me, ye).isoformat()))
        counts = {(r.item_id, r.entry_date): r.count for r in rows}
    md, yd = dates(ms, me), dates(ys, ye)
    series = []
    for item in items:
        meta = metadata(item)
        meta['item_id'] = meta.pop('id')
        days = [dict(date=d, count=counts.get((item.id, d), 0)) for d in yd]
        series.append(dict(**meta, max_count=max(d['count'] for d in days), days=days))
    return dict(month=month, year=year, **calendar, items=[metadata(r) for r in items],
        month_days=[dict(date=d, counts={id: counts[(id,d)] for id in ids if counts.get((id,d),0)>=1}) for d in md],
        month_max_counts={id: max(counts.get((id,d),0) for d in md) for id in ids}, year_series=series,
        month_summary=summary(ms,me,today,items,counts), year_summary=summary(ys,ye,today,items,counts))
