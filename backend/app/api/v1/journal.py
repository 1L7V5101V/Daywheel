from typing import Annotated
from fastapi import APIRouter, Depends, Query, Response
from app.api.deps import database, data_identity, sync_after_commit
from app.schemas.journal import JournalItemCreate, JournalItemPatch, JournalDisplayOrder, JournalIncrement, JournalItemResponse, JournalEntryResponse, JournalClearResponse, JournalEntriesResponse, JournalStatsResponse, LocalDate
from app.services.journal_service import JournalService
from app.services.journal_stats import statistics

router = APIRouter(prefix='/journal', tags=['journal'])


def service(identity=Depends(data_identity), db=Depends(database)):
    return JournalService(db, identity.user.id)


@router.get('/items', response_model=list[JournalItemResponse])
def items(include_archived: bool = False, svc=Depends(service)):
    return svc.list(include_archived)


@router.post('/items', status_code=201, response_model=JournalItemResponse, dependencies=[sync_after_commit("journal", "journal.item_created")])
def create(body: JournalItemCreate, svc=Depends(service)):
    return svc.create(body.model_dump())


@router.put('/items/display-order', response_model=list[JournalItemResponse], dependencies=[sync_after_commit("journal", "journal.items_reordered")])
def order(body: JournalDisplayOrder, svc=Depends(service)):
    return svc.order(body.model_dump()['items'])


@router.patch('/items/{id}', response_model=JournalItemResponse, dependencies=[sync_after_commit("journal", "journal.item_updated")])
def patch(id: str, body: JournalItemPatch, svc=Depends(service)):
    return svc.patch(id, body.model_dump(exclude_unset=True))


@router.post('/items/{id}/archive', response_model=JournalItemResponse, dependencies=[sync_after_commit("journal", "journal.item_archived")])
def archive(id: str, svc=Depends(service)):
    return svc.archive(id)


@router.post('/items/{id}/restore', response_model=JournalItemResponse, dependencies=[sync_after_commit("journal", "journal.item_restored")])
def restore(id: str, svc=Depends(service)):
    return svc.archive(id, restore=True)


@router.delete('/items/{id}', status_code=204, dependencies=[sync_after_commit("journal", "journal.item_deleted")])
def delete(id: str, svc=Depends(service)):
    svc.delete(id)
    return Response(status_code=204)


@router.get('/entries', response_model=JournalEntriesResponse)
def entries(from_date: LocalDate, to_date: LocalDate, svc=Depends(service)):
    return svc.entries(from_date, to_date)


@router.post('/entries/increment', response_model=JournalEntryResponse, dependencies=[sync_after_commit("journal", "journal.incremented")])
def increment(body: JournalIncrement, svc=Depends(service)):
    return svc.increment(body.item_id, body.entry_date)


@router.delete('/entries', response_model=JournalClearResponse, dependencies=[sync_after_commit("journal", "journal.cleared")])
def clear(item_id: str, entry_date: LocalDate, svc=Depends(service)):
    return svc.clear(item_id, entry_date)


@router.get('/stats', response_model=JournalStatsResponse)
def stats(month: str | None = None, year: str | None = None,
          item_ids: Annotated[list[str] | None, Query()] = None, svc=Depends(service)):
    return statistics(svc, month, year, item_ids or [])
