"""Background scheduler that starts/stops containers on cron expressions."""
from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger

from .database import get_db_connection, log_activity
from .remote import run_remote_command
from .validators import is_safe_name

scheduler = BackgroundScheduler()


def execute_schedule_action(container_name: str, action: str):
    # Re-validate: rows may predate input validation
    if action not in {"start", "stop"} or not is_safe_name(container_name):
        return
    run_remote_command(f"docker {action} {container_name}")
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
