"""Two-step exchange engine. Planning never mutates ORM objects or the database."""
import csv
import io
import json
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import select, delete
from app.models import ActivityCategory, ActivityType, ActivityRecord, TodoItem, JournalItem, JournalEntry, UserSettings
from app.schemas.data import PortableData
from app.schemas.journal import JournalItemCreate
from app.schemas.timewheel import CategoryCreate, TypeCreate
from app.api.serialization import serialize, timestamp
from app.services.auth_service import now_seconds
from app.services.seed_service import new_id

TABLES = {'activity_categories': ActivityCategory, 'activity_types': ActivityType,
          'activity_records': ActivityRecord, 'todo_items': TodoItem,
          'journal_items': JournalItem, 'journal_entries': JournalEntry}
SUMMARY = dict(zip(TABLES, ('categories', 'types', 'records', 'todos', 'journal_items', 'journal_entries')))
HEADERS = {'timewheel': ['category', 'activity_type', 'is_unrecorded', 'start_at', 'end_at', 'note'],
           'todo': ['title', 'created_at', 'completed_at', 'incomplete_since'],
           'journal': ['item_name', 'icon', 'color', 'entry_date', 'count']}
SETTINGS = ('primary_timezone first_record_start_at theme timewheel_reminder_enabled '
            'timewheel_reminder_interval_min dnd_enabled dnd_start_hhmm dnd_end_hhmm '
            'journal_reminder_enabled journal_reminder_time_hhmm').split()
KINDS = {'activity_records': 'activity_record', 'todo_items': 'todo_item', 'journal_entries': 'journal_entry'}

def normalized(value):
    return value.strip().lower()

class ImportExportService:
    def __init__(self, db, user_id):
        self.db, self.user_id = db, user_id
        self.settings = db.get(UserSettings, user_id)

    def rows(self, key):
        model = TABLES[key]
        query = select(model).where(model.user_id == self.user_id).order_by(model.id)
        if key in ('activity_records', 'todo_items'):
            query = query.where(model.deleted_at.is_(None))
        return list(self.db.scalars(query))

    def empty(self):
        return not any(self.rows(key) for key in KINDS)

    def export_json(self, from_date=None, to_date=None):
        if from_date and to_date and from_date > to_date:
            raise HTTPException(400, 'from must not be after to')
        zone = ZoneInfo(self.settings.primary_timezone)
        lower = int(datetime.combine(from_date, time(), zone).timestamp()) if from_date else None
        upper = int(datetime.combine(to_date + timedelta(days=1), time(), zone).timestamp()) if to_date and to_date < date.max else None
        data = dict(format_version=1, exported_at=timestamp(now_seconds()),
                    settings={k: v for k, v in serialize(self.settings).items() if k in SETTINGS})
        for key in TABLES:
            rows = self.rows(key)
            if key == 'activity_records':
                rows = [r for r in rows if (lower is None or r.end_at > lower) and (upper is None or r.start_at < upper)]
            elif key == 'todo_items':
                rows = [r for r in rows if (lower is None or r.created_at >= lower) and (upper is None or r.created_at < upper)]
            elif key == 'journal_entries':
                rows = [r for r in rows if (from_date is None or r.entry_date >= from_date.isoformat()) and (to_date is None or r.entry_date <= to_date.isoformat())]
            data[key] = [serialize(r, exclude=('user_id', 'version', 'deleted_at', 'normalized_title', 'normalized_name')) for r in rows]
        return data

    def export_csv(self, module, from_date=None, to_date=None):
        data = self.export_json(from_date, to_date)
        categories = {r['id']: r for r in data['activity_categories']}
        types = {r['id']: r for r in data['activity_types']}
        items = {r['id']: r for r in data['journal_items']}
        output = io.StringIO(newline='')
        writer = csv.writer(output)
        writer.writerow(HEADERS[module])
        if module == 'timewheel':
            for r in data['activity_records']:
                typ = types.get(r['activity_type_id'])
                writer.writerow([categories[typ['category_id']]['name'] if typ else '', typ['name'] if typ else '',
                                 str(r['is_unrecorded']).lower(), r['start_at'], r['end_at'], r['note']])
        elif module == 'todo':
            for r in data['todo_items']:
                writer.writerow([r[k] for k in HEADERS[module]])
        else:
            for r in data['journal_entries']:
                item = items[r['item_id']]
                writer.writerow([item['name'], item['icon'], item['color'], r['entry_date'], r['count']])
        return output.getvalue()

    def parse(self, body):
        if len(body.content.encode('utf-8')) > 10 * 1024 * 1024:
            raise HTTPException(413, 'Import exceeds 10 MiB')
        try:
            if body.format == 'json':
                def unique_object(pairs):
                    result = {}
                    for key, value in pairs:
                        if key in result:
                            raise ValueError(f'Duplicate JSON key: {key}')
                        result[key] = value
                    return result
                raw = json.loads(body.content, object_pairs_hook=unique_object)
            else:
                if body.module is None:
                    raise ValueError('CSV requires module')
                raw = self.parse_csv(body.content, body.module)
            data = PortableData.model_validate(raw).model_dump()
            self.validate_references(data)
            return data
        except (ValueError, TypeError, KeyError, csv.Error, ValidationError, OverflowError, RecursionError) as exc:
            raise HTTPException(400, f'Invalid import: {exc}') from exc

    def parse_csv(self, content, module):
        reader = csv.DictReader(io.StringIO(content.lstrip('\ufeff'), newline=''), strict=True)
        if reader.fieldnames != HEADERS[module]:
            raise ValueError('CSV header does not match module')
        raw = self.export_json()
        for key in TABLES:
            raw[key] = []
        stamp = timestamp(now_seconds())
        raw['settings']['first_record_start_at'] = None
        def metadata(**values):
            return dict(id=new_id(), created_at=stamp, updated_at=stamp, **values)
        categories, types, items = {}, {}, {}
        for row in reader:
            if None in row or any(v is None for v in row.values()):
                raise ValueError(f'Malformed CSV row {reader.line_num}')
            if module == 'todo':
                raw['todo_items'].append(metadata(title=row['title'], completed_at=row['completed_at'] or None,
                    incomplete_since=row['incomplete_since']) | {'created_at': row['created_at']})
            elif module == 'journal':
                JournalItemCreate.model_validate(dict(name=row['item_name'], icon=row['icon'], color=row['color']))
                key = normalized(row['item_name'])
                if key not in items:
                    item = metadata(name=row['item_name'], icon=row['icon'], color=row['color'], display_order=len(items), archived_at=None)
                    raw['journal_items'].append(item)
                    items[key] = item['id']
                raw['journal_entries'].append(metadata(item_id=items[key], entry_date=row['entry_date'], count=int(row['count'])))
            else:
                flag = row['is_unrecorded'].lower()
                if flag not in ('true', 'false', '1', '0'):
                    raise ValueError('is_unrecorded must be true or false')
                unrecorded = flag in ('true', '1')
                type_id = None
                if not unrecorded:
                    CategoryCreate.model_validate(dict(name=row['category'], color='#A79B8E'))
                    TypeCreate.model_validate(dict(name=row['activity_type'], category_id='csv'))
                    cat_key = normalized(row['category'])
                    if cat_key not in categories:
                        cat = metadata(name=row['category'], color='#A79B8E', sort_order=len(categories), archived_at=None)
                        raw['activity_categories'].append(cat)
                        categories[cat_key] = cat['id']
                    type_key = (cat_key, normalized(row['activity_type']))
                    if type_key not in types:
                        typ = metadata(category_id=categories[cat_key], name=row['activity_type'], category_sort_order=len(types),
                                       display_order=len(types), archived_at=None, archived_with_category=False)
                        raw['activity_types'].append(typ)
                        types[type_key] = typ['id']
                    type_id = types[type_key]
                raw['activity_records'].append(metadata(activity_type_id=type_id, is_unrecorded=unrecorded,
                    start_at=row['start_at'], end_at=row['end_at'], note=row['note'], is_placeholder=False))
        return raw

    def validate_references(self, data):
        for key in TABLES:
            ids = [r['id'] for r in data[key]]
            if len(set(ids)) != len(ids):
                raise ValueError(f'Duplicate IDs in {key}')
        categories = {r['id'] for r in data['activity_categories']}
        types = {r['id'] for r in data['activity_types']}
        items = {r['id'] for r in data['journal_items']}
        if any(r['category_id'] not in categories for r in data['activity_types']):
            raise ValueError('Unknown category reference')
        for r in data['activity_records']:
            if r['is_unrecorded'] != (r['activity_type_id'] is None) or (not r['is_unrecorded'] and r['activity_type_id'] not in types):
                raise ValueError('Invalid activity type reference')
        if any(r['item_id'] not in items for r in data['journal_entries']):
            raise ValueError('Unknown journal item reference')
        active_names = [normalized(r['name']) for r in data['journal_items'] if r['archived_at'] is None]
        if len(set(active_names)) != len(active_names):
            raise ValueError('Duplicate active journal item names')

    def plan(self, data, restore=False):
        """Return detached insert values and conflicts, including file-local duplicates."""
        current = {key: self.rows(key) for key in TABLES}
        inserts = {key: [] for key in TABLES}
        mappings = {}
        for key, parent in (('activity_categories', None), ('activity_types', 'category_id'), ('journal_items', None)):
            matches = {}
            for r in current[key]:
                match = (r.category_id, normalized(r.name)) if parent else normalized(r.name)
                matches.setdefault(match, r.id)
            mappings[key] = {}
            for source in data[key]:
                row = source.copy()
                if parent:
                    row[parent] = mappings['activity_categories'][row[parent]]
                match = (row[parent], normalized(row['name'])) if parent else normalized(row['name'])
                existing = None if restore else matches.get(match)
                target = existing or (row['id'] if restore else new_id())
                mappings[key][source['id']] = target
                if existing is None:
                    row['id'] = target
                    inserts[key].append(row)
                    matches[match] = target
        intervals = [(r.start_at, r.end_at) for r in current['activity_records']]
        titles = {r.normalized_title for r in current['todo_items'] if r.completed_at is None}
        entries = {(r.item_id, r.entry_date) for r in current['journal_entries']}
        zone = data['settings']['primary_timezone'] if restore else self.settings.primary_timezone
        now = now_seconds()
        today = datetime.fromtimestamp(now, ZoneInfo(zone)).date().isoformat()
        conflicts, accepted = [], {key: [] for key in KINDS}
        for key in KINDS:
            for index, source in enumerate(data[key], 1):
                row, reason = source.copy(), None
                if key == 'activity_records':
                    if row['end_at'] <= row['start_at']:
                        reason = 'invalid_interval'
                    elif row['end_at'] > now:
                        reason = 'future_time'
                    elif any(row['start_at'] < end and row['end_at'] > start for start, end in intervals):
                        reason = 'overlap'
                    if reason is None:
                        intervals.append((row['start_at'], row['end_at']))
                        if row['activity_type_id'] is not None:
                            row['activity_type_id'] = mappings['activity_types'][row['activity_type_id']]
                elif key == 'todo_items':
                    title = normalized(row['title'])
                    if not title or len(row['title']) > 200:
                        reason = 'invalid_title'
                    elif row['completed_at'] is None and title in titles:
                        reason = 'duplicate_title'
                    if reason is None and row['completed_at'] is None:
                        titles.add(title)
                else:
                    row['item_id'] = mappings['journal_items'][row['item_id']]
                    pair = (row['item_id'], row['entry_date'])
                    if not 1 <= row['count'] <= 99:
                        reason = 'invalid_count'
                    elif row['entry_date'] > today:
                        reason = 'future_date'
                    elif pair in entries:
                        reason = 'duplicate_entry'
                    if reason is None:
                        entries.add(pair)
                if reason:
                    conflicts.append(dict(row_index=index, kind=KINDS[key], reason=reason, detail=f'{key} row {index}: {reason}'))
                else:
                    accepted[key].append(source.copy())
                    row['id'] = row['id'] if restore else new_id()
                    inserts[key].append(row)
        if restore:
            # IDs are globally unique in this schema. Never overwrite another account.
            for key, rows in inserts.items():
                for row in rows:
                    existing = self.db.get(TABLES[key], row['id'])
                    if existing is not None and existing.user_id != self.user_id:
                        raise HTTPException(400, 'Original ID belongs to another user; import into a separate empty instance')
        summary = {SUMMARY[k]: len(v) for k, v in inserts.items()}
        return inserts, conflicts, summary, accepted

    def apply(self, data, restore):
        inserts, conflicts, summary, _ = self.plan(data, restore)
        if restore:
            for key in ('activity_records', 'todo_items', 'journal_entries', 'activity_types', 'activity_categories', 'journal_items'):
                self.db.execute(delete(TABLES[key]).where(TABLES[key].user_id == self.user_id))
            for key, value in data['settings'].items():
                setattr(self.settings, key, value)
        for key, rows in inserts.items():
            for source in rows:
                values = dict(source, user_id=self.user_id, version=1)
                if key == 'todo_items':
                    values['normalized_title'] = normalized(values['title'])
                if key == 'journal_items':
                    values['normalized_name'] = normalized(values['name'])
                self.db.add(TABLES[key](**values))
            self.db.flush()
        starts = [r['start_at'] for r in inserts['activity_records']]
        if starts and (self.settings.first_record_start_at is None or min(starts) < self.settings.first_record_start_at):
            self.settings.first_record_start_at = min(starts)
        if restore or starts:
            self.settings.updated_at = now_seconds()
            self.settings.version += 1
        self.db.flush()
        return summary, conflicts
