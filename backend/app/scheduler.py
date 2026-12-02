"""Background scheduler that starts/stops containers on cron expressions."""
import shlex

from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger

from .database import get_db_connection, log_activity
from .remote import run_remote_command
from .services import build_service_command, get_service
from .validators import is_safe_name

scheduler = BackgroundScheduler()


def schedule_command(target: str, action: str) -> str | None:
    """Command for a scheduled action, or None if the row is not valid.

    ``target`` is a container name, or the id of a configured compose stack.
    Rows may predate input validation, so everything is re-validated here.
    """
    if action not in {"start", "stop"} or not is_safe_name(target):
        return None
    svc = get_service(target)
    if svc is not None and svc.type == "compose":
        return build_service_command(svc.id, action)
    return f"docker {action} {shlex.quote(target)}"


def execute_schedule_action(container_name: str, action: str):
    command = schedule_command(container_name, action)
    if command is None:
        return
    run_remote_command(command)
    log_activity("scheduler", f"DOCKER_{action.upper()}", f"Auto-scheduled action for {container_name}", "127.0.0.1")


def reload_schedules():
    scheduler.remove_all_jobs()
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT id, container_name, action, cron_expression FROM container_schedules")
    schedules = cursor.fetchall()
    conn.close()

    for sched in schedules:
        try:
            trigger = CronTrigger.from_crontab(sched["cron_expression"])
            scheduler.add_job(
                execute_schedule_action,
                trigger=trigger,
                args=[sched["container_name"], sched["action"]],
                id=str(sched["id"]),
                replace_existing=True,
            )
        except Exception as e:  # noqa: BLE001
            print(f"Error parsing cron {sched['cron_expression']}: {e}")


def start():
    if not scheduler.running:
        scheduler.start()
    reload_schedules()


def shutdown():
    if scheduler.running:
        scheduler.shutdown(wait=False)
