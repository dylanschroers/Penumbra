//! The server's agent tools, bound to the server's task store. Every outcome
//! is text for the model, refusals included.

use serde_json::{Map, Value};

use crate::{
    js,
    sync::{
        agent_tasks::{AgentTasks, NewTask},
        model::SyncTask,
    },
};

use super::{
    dates,
    schema::{self, Field, Kind, Presence},
    weather,
};

const PRIORITIES: &[&str] = &["low", "medium", "high"];
const STATUSES: &[&str] = &["todo", "doing", "done"];
const TITLE: Kind = Kind::Text {
    min: Some(1),
    max: Some(200),
};

const CREATE_TASK: &[Field] = &[
    Field {
        key: "title",
        kind: TITLE,
        presence: Presence::Required,
    },
    Field {
        key: "priority",
        kind: Kind::OneOf(PRIORITIES),
        presence: Presence::Default("medium"),
    },
    Field {
        key: "dueAt",
        kind: Kind::Text {
            min: None,
            max: None,
        },
        presence: Presence::Optional,
    },
    Field {
        key: "notes",
        kind: Kind::Text {
            min: None,
            max: Some(10_000),
        },
        presence: Presence::Optional,
    },
];
const LIST_TASKS: &[Field] = &[Field {
    key: "status",
    kind: Kind::OneOf(STATUSES),
    presence: Presence::Optional,
}];
const BY_TITLE: &[Field] = &[Field {
    key: "title",
    kind: Kind::Text {
        min: Some(1),
        max: None,
    },
    presence: Presence::Required,
}];
const GET_WEATHER: &[Field] = &[Field {
    key: "location",
    kind: TITLE,
    presence: Presence::Required,
}];

/// zod's error for a `dueAt` outside `toISOString`'s four-digit years.
const BAD_DUE_AT: &str = "[\n  {\n    \"code\": \"invalid_string\",\n    \"validation\": \"datetime\",\n    \"message\": \"Invalid datetime\",\n    \"path\": [\n      \"dueAt\"\n    ]\n  }\n]";

fn fields(name: &str) -> Option<&'static [Field]> {
    Some(match name {
        "create_task" => CREATE_TASK,
        "list_tasks" => LIST_TASKS,
        "complete_task" | "delete_task" => BY_TITLE,
        "get_weather" => GET_WEATHER,
        _ => return None,
    })
}

fn text(args: &Map<String, Value>, key: &str) -> Option<String> {
    args.get(key).and_then(Value::as_str).map(str::to_owned)
}

/// Exact title first, then the first containing it, case-insensitively.
fn find_by_title<'a>(tasks: &'a [SyncTask], title: &str) -> Option<&'a SyncTask> {
    let query = js::trim(title).to_lowercase();
    tasks
        .iter()
        .find(|task| task.title.to_lowercase() == query)
        .or_else(|| {
            tasks
                .iter()
                .find(|task| task.title.to_lowercase().contains(&query))
        })
}

pub struct ServerTools<'a, W> {
    pub tasks: &'a AgentTasks,
    pub weather: &'a W,
    pub time_zone: &'a jiff::tz::TimeZone,
}

impl<W: weather::JsonSource + Sync> ServerTools<'_, W> {
    pub async fn run(&self, name: &str, args: &Value) -> String {
        let Some(fields) = fields(name) else {
            return format!("Unknown tool: {name}");
        };
        let parsed = match schema::parse(args, fields) {
            Ok(parsed) => parsed,
            Err(issues) => return format!("Invalid arguments for {name} — {}", issues.join("; ")),
        };
        match self.execute(name, &parsed).await {
            Ok(result) => result,
            Err(message) => format!("Tool {name} failed: {message}"),
        }
    }

    async fn execute(&self, name: &str, args: &Map<String, Value>) -> Result<String, String> {
        let failed = |error: crate::db::DbError| error.to_string();
        match name {
            "create_task" => {
                let due_at =
                    text(args, "dueAt").and_then(|due| dates::to_iso(&due, self.time_zone));
                if due_at
                    .as_deref()
                    .is_some_and(|due| !crate::clock::is_zod_datetime(due))
                {
                    return Err(BAD_DUE_AT.to_owned());
                }
                let task = self
                    .tasks
                    .create(NewTask {
                        title: text(args, "title").unwrap_or_default(),
                        priority: text(args, "priority").unwrap_or_else(|| "medium".to_owned()),
                        due_at,
                        notes: text(args, "notes"),
                    })
                    .await
                    .map_err(failed)?
                    .ok_or("the created task could not be read back")?;
                Ok(format!(
                    "Created task \"{}\" ({} priority).",
                    task.title, task.priority
                ))
            }
            "list_tasks" => {
                let status = text(args, "status");
                let tasks: Vec<SyncTask> = self
                    .tasks
                    .list()
                    .await
                    .map_err(failed)?
                    .into_iter()
                    .filter(|task| status.as_ref().is_none_or(|status| &task.status == status))
                    .collect();
                if tasks.is_empty() {
                    return Ok("No matching tasks.".to_owned());
                }
                Ok(tasks
                    .iter()
                    .map(|task| format!("- {} [{}, {}]", task.title, task.status, task.priority))
                    .collect::<Vec<_>>()
                    .join("\n"))
            }
            "complete_task" | "delete_task" => {
                let title = text(args, "title").unwrap_or_default();
                let tasks = self.tasks.list().await.map_err(failed)?;
                let Some(task) = find_by_title(&tasks, &title) else {
                    return Ok(format!("No task matching \"{title}\"."));
                };
                if name == "complete_task" {
                    self.tasks
                        .set_status(&task.id, "done")
                        .await
                        .map_err(failed)?;
                    Ok(format!("Marked \"{}\" as done.", task.title))
                } else {
                    self.tasks.delete(&task.id).await.map_err(failed)?;
                    Ok(format!("Deleted \"{}\".", task.title))
                }
            }
            "get_weather" => Ok(weather::report(
                self.weather,
                &text(args, "location").unwrap_or_default(),
            )
            .await),
            _ => Ok(format!("Unknown tool: {name}")),
        }
    }
}
