from __future__ import annotations

import json
import os
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

PARAMETER_TARGET_KEY = "embedding_service"
PARAMETER_REGISTRY_PATH = (
    Path(__file__).resolve().parents[5] / "config" / "parameter-registry.json"
)


@dataclass(frozen=True)
class ServiceSettings:
    model_name: str
    embedding_dtype: str
    rerank_enabled: bool
    rerank_model_name: str
    device: str
    rerank_device: str
    batch_size: int
    rerank_batch_size: int
    embedding_profile_mode: str
    rerank_profile: bool
    access_log: bool
    trust_remote_code: bool
    rerank_trust_remote_code: bool
    rerank_warm_on_startup: bool
    api_key: str | None
    rerank_api_key: str | None


@lru_cache(maxsize=1)
def get_settings() -> ServiceSettings:
    embedding_api_key = empty_to_none(read_optional_string_parameter("embeddingApiKey"))
    rerank_api_key = empty_to_none(read_optional_string_parameter("rerankApiKey"))

    return ServiceSettings(
        model_name=read_required_string_parameter("embeddingModelName"),
        embedding_dtype=read_required_enum_parameter("embeddingDtype"),
        rerank_enabled=read_required_bool_parameter("rerankEnabled"),
        rerank_model_name=read_required_string_parameter("rerankModelName"),
        device=read_required_enum_parameter("embeddingDevice"),
        rerank_device=read_required_enum_parameter("rerankDevice"),
        batch_size=read_required_int_parameter("embeddingBatchSize"),
        rerank_batch_size=read_required_int_parameter("rerankBatchSize"),
        embedding_profile_mode=read_required_enum_parameter("embeddingProfileMode"),
        rerank_profile=read_required_bool_parameter("rerankProfile"),
        access_log=read_required_bool_parameter("embeddingAccessLog"),
        trust_remote_code=read_required_bool_parameter("embeddingTrustRemoteCode"),
        rerank_trust_remote_code=read_required_bool_parameter("rerankTrustRemoteCode"),
        rerank_warm_on_startup=read_required_bool_parameter("rerankWarmOnStartup"),
        api_key=embedding_api_key,
        rerank_api_key=rerank_api_key if rerank_api_key is not None else embedding_api_key,
    )


@lru_cache(maxsize=1)
def get_parameter_definition_map() -> dict[str, dict[str, Any]]:
    with PARAMETER_REGISTRY_PATH.open("r", encoding="utf-8") as file_handle:
        registry_payload = json.load(file_handle)

    if not isinstance(registry_payload, dict):
        raise ValueError("Parameter registry root must be an object.")

    targets = registry_payload.get("targets")

    if not isinstance(targets, dict):
        raise ValueError("Parameter registry targets must be an object.")

    shared_parameter_map = parse_shared_parameter_map(
        registry_payload.get("sharedParameters")
    )

    target = targets.get(PARAMETER_TARGET_KEY)

    if not isinstance(target, dict):
        raise ValueError(
            f"Missing target '{PARAMETER_TARGET_KEY}' in {PARAMETER_REGISTRY_PATH}."
        )

    raw_parameters = target.get("parameters")

    if not isinstance(raw_parameters, list):
        raise ValueError(
            f"Target '{PARAMETER_TARGET_KEY}' parameters must be a list."
        )

    resolved_parameters = [
        resolve_target_parameter_entry(
            item,
            shared_parameter_map,
            parameter_index=index,
        )
        for index, item in enumerate(raw_parameters)
    ]

    parameter_entries = [
        item
        for item in resolved_parameters
        if isinstance(item, dict) and isinstance(item.get("key"), str)
    ]

    if len(parameter_entries) != len(resolved_parameters):
        raise ValueError(
            f"Target '{PARAMETER_TARGET_KEY}' contains invalid parameter entries."
        )

    parameter_map = {
        str(parameter["key"]): parameter
        for parameter in parameter_entries
    }

    if len(parameter_map) != len(parameter_entries):
        raise ValueError(
            f"Target '{PARAMETER_TARGET_KEY}' contains duplicate parameter keys."
        )

    return parameter_map


def parse_shared_parameter_map(
    raw_shared_parameters: Any,
) -> dict[str, dict[str, Any]]:
    if raw_shared_parameters is None:
        return {}

    if not isinstance(raw_shared_parameters, dict):
        raise ValueError("Parameter registry sharedParameters must be an object.")

    if not all(
        isinstance(shared_key, str) and isinstance(shared_definition, dict)
        for shared_key, shared_definition in raw_shared_parameters.items()
    ):
        raise ValueError(
            "Parameter registry sharedParameters entries must be object values keyed by strings."
        )

    return {
        shared_key: {
            "key": shared_key,
            **shared_definition,
        }
        for shared_key, shared_definition in raw_shared_parameters.items()
    }


def resolve_target_parameter_entry(
    item: Any,
    shared_parameter_map: dict[str, dict[str, Any]],
    parameter_index: int,
) -> dict[str, Any]:
    if not isinstance(item, dict):
        raise ValueError(
            f"Target '{PARAMETER_TARGET_KEY}' parameter at index {parameter_index} must be an object."
        )

    shared_key = item.get("shared")

    if shared_key is None:
        return item

    if not isinstance(shared_key, str) or shared_key.strip() == "":
        raise ValueError(
            f"Target '{PARAMETER_TARGET_KEY}' parameter at index {parameter_index} has invalid shared reference."
        )

    shared_definition = shared_parameter_map.get(shared_key)

    if shared_definition is None:
        raise ValueError(
            f"Target '{PARAMETER_TARGET_KEY}' parameter at index {parameter_index} references unknown shared parameter '{shared_key}'."
        )

    if "key" in item:
        raise ValueError(
            f"Target '{PARAMETER_TARGET_KEY}' parameter at index {parameter_index} may not define key when shared is set."
        )

    overrides = {
        field: field_value
        for field, field_value in item.items()
        if field != "shared"
    }

    return {
        **shared_definition,
        **overrides,
        "key": shared_key,
    }


def read_optional_string_parameter(parameter_key: str) -> str | None:
    value = read_parameter_value(parameter_key)

    if value is None:
        return None

    if not isinstance(value, str):
        raise ValueError(f"Parameter '{parameter_key}' must resolve to a string.")

    return value


def read_required_string_parameter(parameter_key: str) -> str:
    value = read_optional_string_parameter(parameter_key)

    if value is None:
        raise ValueError(f"Parameter '{parameter_key}' must resolve to a string.")

    return value


def read_required_enum_parameter(parameter_key: str) -> str:
    definition = get_parameter_definition(parameter_key)
    value = read_required_string_parameter(parameter_key)
    enum_values = definition.get("enumValues")

    if not isinstance(enum_values, list) or not all(
        isinstance(item, str) for item in enum_values
    ):
        raise ValueError(
            f"Parameter '{parameter_key}' must define enumValues in registry."
        )

    if value not in enum_values:
        raise ValueError(
            f"Parameter '{parameter_key}' resolved to '{value}', expected one of: {', '.join(enum_values)}."
        )

    return value


def read_required_int_parameter(parameter_key: str) -> int:
    value = read_parameter_value(parameter_key)

    if not isinstance(value, int):
        raise ValueError(f"Parameter '{parameter_key}' must resolve to an integer.")

    return value


def read_required_bool_parameter(parameter_key: str) -> bool:
    value = read_parameter_value(parameter_key)

    if not isinstance(value, bool):
        raise ValueError(f"Parameter '{parameter_key}' must resolve to a boolean.")

    return value


def read_parameter_value(parameter_key: str) -> str | int | bool | None:
    definition = get_parameter_definition(parameter_key)
    parameter_type = definition.get("type")

    if parameter_type not in {"string", "number", "boolean", "enum"}:
        raise ValueError(
            f"Parameter '{parameter_key}' has unsupported type '{parameter_type}'."
        )

    env_value = first_defined_string(
        [
            os.getenv(env_name)
            for env_name in definition.get("envVars", [])
            if isinstance(env_name, str)
        ]
    )

    if env_value is not None:
        return parse_value_by_type(
            parameter_type,
            env_value,
            source_label=f"env:{'|'.join(definition.get('envVars', []))}",
        )

    default_value = definition.get("default")

    if default_value is None:
        return None

    if isinstance(default_value, bool):
        if parameter_type != "boolean":
            raise ValueError(
                f"Parameter '{parameter_key}' has boolean default for non-boolean type '{parameter_type}'."
            )
        return default_value

    if isinstance(default_value, int):
        if parameter_type != "number":
            raise ValueError(
                f"Parameter '{parameter_key}' has numeric default for non-number type '{parameter_type}'."
            )
        return default_value

    if isinstance(default_value, str):
        return parse_value_by_type(
            parameter_type,
            default_value,
            source_label=f"default:{parameter_key}",
        )

    raise ValueError(
        f"Parameter '{parameter_key}' has unsupported default type '{type(default_value)}'."
    )


def parse_value_by_type(
    parameter_type: str,
    value: str,
    source_label: str,
) -> str | int | bool:
    if parameter_type in {"string", "enum"}:
        return value

    if parameter_type == "number":
        return parse_int(value=value, source_label=source_label)

    if parameter_type == "boolean":
        return parse_bool(value=value, source_label=source_label)

    raise ValueError(f"Unsupported parameter type '{parameter_type}'.")


def get_parameter_definition(parameter_key: str) -> dict[str, Any]:
    definition = get_parameter_definition_map().get(parameter_key)

    if definition is None:
        raise ValueError(
            f"Missing parameter '{parameter_key}' in target '{PARAMETER_TARGET_KEY}'."
        )

    return definition


def empty_to_none(value: str | None) -> str | None:
    if value is None:
        return None

    stripped = value.strip()

    if stripped == "":
        return None

    return stripped


def parse_bool(value: str, source_label: str) -> bool:
    normalized = value.strip().lower()

    if normalized in {"1", "true", "yes", "on"}:
        return True

    if normalized in {"0", "false", "no", "off"}:
        return False

    raise ValueError(
        f"Invalid boolean value from {source_label}: {value}"
    )


def parse_int(value: str, source_label: str) -> int:
    try:
        parsed = int(value)
    except ValueError as error:
        raise ValueError(
            f"Invalid integer value from {source_label}: {value}"
        ) from error

    return parsed


def first_defined_string(values: list[str | None]) -> str | None:
    return next(
        (value for value in values if value is not None and value.strip() != ""),
        None,
    )
