from typing import Annotated
from fastapi import APIRouter, Depends, Query, Response
from app.api.deps import database, data_identity, sync_after_commit
from app.api.serialization import serialize
from app.schemas.timewheel import (
    CategoryCreate, CategoryPatch, TypeCreate, TypePatch, DisplayOrder,
    Quick, Backfill, RecordCreate, RecordPatch, Boundary, Timestamp,
    CategoryResponse, TypeResponse, CategoriesResponse, RecordResponse, RecordsResponse,
    MonthStatsResponse, HeatmapStatsResponse,
)
from app.services.timewheel_service import TimewheelService
from app.services.timewheel_stats import TimewheelStats

router = APIRouter(prefix='/timewheel', tags=['timewheel'])

def service(identity=Depends(data_identity), db=Depends(database)):
    return TimewheelService(db, identity.user.id)

def changes(body):
    return body.model_dump(exclude_unset=True)


def stats_service(identity=Depends(data_identity), db=Depends(database)):
    return TimewheelStats(db, identity.user.id)


@router.get('/stats/month', response_model=MonthStatsResponse)
def month_stats(month: str, tz: str = 'UTC', svc=Depends(stats_service)):
    return svc.month(month, tz)


@router.get('/stats/heatmap', response_model=HeatmapStatsResponse)
def heatmap_stats(from_date: Annotated[str, Query(alias='from')],
                  to_date: Annotated[str, Query(alias='to')], tz: str = 'UTC',
                  category_id: str | None = None, type_id: str | None = None,
                  svc=Depends(stats_service)):
    return svc.heatmap(from_date, to_date, tz, category_id, type_id)

@router.get('/categories', response_model=CategoriesResponse)
def list_categories(include_archived: bool = False, svc=Depends(service)):
    return svc.list_categories(include_archived)

@router.post('/categories', status_code=201, response_model=CategoryResponse, dependencies=[sync_after_commit("timewheel", "category.created")])
def create_category(body: CategoryCreate, svc=Depends(service)):
    return serialize(svc.create_category(body.model_dump()))

@router.patch('/categories/{id}', response_model=CategoryResponse, dependencies=[sync_after_commit("timewheel", "category.updated")])
def patch_category(id: str, body: CategoryPatch, svc=Depends(service)):
    return serialize(svc.patch_category(id, changes(body)))

@router.post('/categories/{id}/archive', response_model=CategoryResponse, dependencies=[sync_after_commit("timewheel", "category.archived")])
def archive_category(id: str, svc=Depends(service)):
    return serialize(svc.archive_category(id))

@router.post('/categories/{id}/restore', response_model=CategoryResponse, dependencies=[sync_after_commit("timewheel", "category.restored")])
def restore_category(id: str, svc=Depends(service)):
    return serialize(svc.restore_category(id))

@router.post('/types', status_code=201, response_model=TypeResponse, dependencies=[sync_after_commit("timewheel", "type.created")])
def create_type(body: TypeCreate, svc=Depends(service)):
    return serialize(svc.create_type(body.model_dump()))

@router.put('/types/display-order', response_model=list[TypeResponse], dependencies=[sync_after_commit("timewheel", "type.reordered")])
def display_order(body: DisplayOrder, svc=Depends(service)):
    return [serialize(r) for r in svc.update_display_order(body.model_dump()['items'])]

@router.patch('/types/{id}', response_model=TypeResponse, dependencies=[sync_after_commit("timewheel", "type.updated")])
def patch_type(id: str, body: TypePatch, svc=Depends(service)):
    return serialize(svc.patch_type(id, changes(body)))

@router.post('/types/{id}/archive', response_model=TypeResponse, dependencies=[sync_after_commit("timewheel", "type.archived")])
def archive_type(id: str, svc=Depends(service)):
    return serialize(svc.archive_type(id))

@router.post('/types/{id}/restore', response_model=TypeResponse, dependencies=[sync_after_commit("timewheel", "type.restored")])
def restore_type(id: str, svc=Depends(service)):
    return serialize(svc.restore_type(id))

@router.get('/records', response_model=RecordsResponse)
def records(from_at: Annotated[Timestamp, Query(alias='from')], to_at: Annotated[Timestamp, Query(alias='to')], svc=Depends(service)):
    return svc.query_records(from_at, to_at)

@router.post('/records', status_code=201, response_model=RecordResponse, dependencies=[sync_after_commit("timewheel", "record.created")])
def create_record(body: RecordCreate, svc=Depends(service)):
    return serialize(svc.insert_record(**body.model_dump()))

@router.post('/records/quick', response_model=RecordResponse, dependencies=[sync_after_commit("timewheel", "record.quick")])
def quick(body: Quick, svc=Depends(service)):
    return serialize(svc.quick(body.activity_type_id))

@router.post('/records/backfill', response_model=RecordResponse, dependencies=[sync_after_commit("timewheel", "record.backfill")])
def backfill(body: Backfill, svc=Depends(service)):
    return serialize(svc.backfill(**body.model_dump()))

@router.post('/records/mark-unrecorded', response_model=list[RecordResponse], dependencies=[sync_after_commit("timewheel", "record.mark_unrecorded")])
def mark_unrecorded(svc=Depends(service)):
    return [serialize(r) for r in svc.mark_unrecorded()]

@router.post('/records/adjust-boundary', response_model=list[RecordResponse], dependencies=[sync_after_commit("timewheel", "record.adjust_boundary")])
def adjust_boundary(body: Boundary, svc=Depends(service)):
    return [serialize(r) for r in svc.adjust_boundary(**body.model_dump())]

@router.patch('/records/{id}', response_model=RecordResponse, dependencies=[sync_after_commit("timewheel", "record.updated")])
def patch_record(id: str, body: RecordPatch, svc=Depends(service)):
    return serialize(svc.patch_record(id, changes(body)))

@router.delete('/records/{id}', status_code=204, dependencies=[sync_after_commit("timewheel", "record.deleted")])
def delete_record(id: str, svc=Depends(service)):
    svc.delete_record(id)
    return Response(status_code=204)

