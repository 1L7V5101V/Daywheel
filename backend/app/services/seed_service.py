from uuid import uuid4
from sqlalchemy import select
from fastapi import HTTPException
from app.models import User, UserSettings, ActivityCategory, ActivityType, JournalItem

CATEGORIES = [
    ("生存必需", "#A3B8D1", ["睡觉", "吃饭", "洗漱"]),
    ("学习与工作", "#9CB7A0", ["科研", "论文", "工作", "编程"]),
    ("娱乐休闲", "#B9A6CE", ["游戏", "刷视频", "听音乐"]),
    ("兴趣爱好", "#D8A5AC", ["绘画", "阅读", "个人项目"]),
    ("自我提升", "#D9B58B", ["运动", "语言学习"]),
    ("日常事务", "#B6B7BA", ["通勤", "购物", "家务"]),
]
JOURNAL_NAMES = ["咖啡因 100 毫克", "饮水 500 毫升", "饮酒 1 杯", "腹痛", "牛奶", "带手机上床", "睡前阅读", "晚间进食"]

def new_id():
    return str(uuid4())

def seed(session, username, password_hash, timezone, now):
    if session.scalar(select(User.id).limit(1)):
        raise HTTPException(403, "Setup is already complete")
    user = User(id=new_id(), username=username, password_hash=password_hash, created_at=now, updated_at=now)
    session.add(user)
    session.flush()
    session.add(UserSettings(user_id=user.id, primary_timezone=timezone, updated_at=now))
    display_order = 0
    for order, (name, color, types) in enumerate(CATEGORIES):
        category = ActivityCategory(id=new_id(), user_id=user.id, name=name, color=color, sort_order=order, created_at=now, updated_at=now)
        session.add(category)
        session.flush()
        for position, name in enumerate(types):
            session.add(ActivityType(id=new_id(), user_id=user.id, category_id=category.id, name=name, category_sort_order=position, display_order=display_order, created_at=now, updated_at=now))
            display_order += 1
    for order, (name, icon) in enumerate(zip(JOURNAL_NAMES, ["☕", "💧", "🍷", "🤕", "🥛", "📱", "📖", "🍽️"])):
        session.add(JournalItem(id=new_id(), user_id=user.id, name=name, normalized_name=name.strip().lower(), icon=icon, color=CATEGORIES[order % 6][1], display_order=order, created_at=now, updated_at=now))
    return user
