from fastapi import APIRouter, Depends, Query, Response
from app.api.deps import database, data_identity, sync_after_commit
from app.api.serialization import serialize
from app.schemas.todo import TodoCreate, TodoPatch, TodoResponse, TodosResponse
from app.services.todo_service import TodoService

router = APIRouter(prefix='/todos', tags=['todos'])


def service(identity=Depends(data_identity), db=Depends(database)):
    return TodoService(db, identity.user.id)


@router.get('', response_model=TodosResponse)
def list_todos(q: str = '', completed_limit: int = Query(50, ge=1, le=200),
               completed_offset: int = Query(0, ge=0), svc=Depends(service)):
    return svc.list(q, completed_limit, completed_offset)


@router.post('', status_code=201, response_model=TodoResponse, dependencies=[sync_after_commit("todo", "todo.created")])
def create_todo(body: TodoCreate, svc=Depends(service)):
    return serialize(svc.create(body.title))


@router.patch('/{id}', response_model=TodoResponse, dependencies=[sync_after_commit("todo", "todo.updated")])
def rename_todo(id: str, body: TodoPatch, svc=Depends(service)):
    return serialize(svc.rename(id, body.title))


@router.post('/{id}/complete', response_model=TodoResponse, dependencies=[sync_after_commit("todo", "todo.completed")])
def complete_todo(id: str, svc=Depends(service)):
    return serialize(svc.complete(id))


@router.post('/{id}/uncomplete', response_model=TodoResponse, dependencies=[sync_after_commit("todo", "todo.uncompleted")])
def uncomplete_todo(id: str, svc=Depends(service)):
    return serialize(svc.uncomplete(id))


@router.delete('/{id}', status_code=204, dependencies=[sync_after_commit("todo", "todo.deleted")])
def delete_todo(id: str, svc=Depends(service)):
    svc.delete(id)
    return Response(status_code=204)


@router.post('/{id}/restore', response_model=TodoResponse, dependencies=[sync_after_commit("todo", "todo.restored")])
def restore_todo(id: str, svc=Depends(service)):
    return serialize(svc.restore(id))
