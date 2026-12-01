"""Optional lifecycle state on digest target bindings.

A binding without ``lifecycle`` stays ``active``; existing protected rosters
therefore keep their current behaviour. The states are display metadata only:
they never authorize trading, suppress evidence collection, or change coverage.
"""
from __future__ import annotations

from collections.abc import Mapping

LIFECYCLE_ACTIVE = 'active'
LIFECYCLE_DORMANT = 'dormant'
LIFECYCLE_DISABLED = 'disabled'
LIFECYCLE_EXPERIMENT = 'experiment'
LIFECYCLE_FROZEN = 'frozen'

LIFECYCLE_STATES = (
    LIFECYCLE_ACTIVE,
    LIFECYCLE_DORMANT,
    LIFECYCLE_DISABLED,
    LIFECYCLE_EXPERIMENT,
    LIFECYCLE_FROZEN,
)
INACTIVE_STATES = (LIFECYCLE_DORMANT, LIFECYCLE_DISABLED)
TAGGED_STATES = (LIFECYCLE_EXPERIMENT, LIFECYCLE_FROZEN)

# Rendering is total for the closed state set; an unknown state must be
# rejected at intake, never silently described as active.
_STATE_TEXT = {
    'zh': {
        LIFECYCLE_DORMANT: '💤 已休眠（按计划不运行）',
        LIFECYCLE_DISABLED: '⏹ 已停用（live=OFF）',
    },
    'en': {
        LIFECYCLE_DORMANT: '💤 Dormant (not planned to run)',
        LIFECYCLE_DISABLED: '⏹ Disabled (live=OFF)',
    },
}
_HEADER_TAG = {
    'zh': {
        LIFECYCLE_EXPERIMENT: '🧪 实验',
        LIFECYCLE_FROZEN: '🧊 冻结',
    },
    'en': {
        LIFECYCLE_EXPERIMENT: '🧪 experiment',
        LIFECYCLE_FROZEN: '🧊 frozen',
    },
}


def validate_lifecycle(binding: Mapping) -> str:
    """Return the binding lifecycle, defaulting only when the key is absent."""
    if not isinstance(binding, Mapping):
        raise ValueError('digest_lifecycle_invalid')
    if 'lifecycle' not in binding:
        return LIFECYCLE_ACTIVE
    value = binding['lifecycle']
    if not isinstance(value, str) or value not in LIFECYCLE_STATES:
        raise ValueError('digest_lifecycle_invalid')
    return value


def lifecycle_of(binding: Mapping) -> str:
    return validate_lifecycle(binding)


def is_inactive(state: str) -> bool:
    return state in INACTIVE_STATES


def state_text(state: str, locale: str) -> str:
    if state not in INACTIVE_STATES:
        raise ValueError('digest_lifecycle_invalid')
    language = 'zh' if locale == 'zh' else 'en'
    return _STATE_TEXT[language][state]


def header_tag(state: str, locale: str) -> str:
    if state not in TAGGED_STATES:
        raise ValueError('digest_lifecycle_invalid')
    language = 'zh' if locale == 'zh' else 'en'
    return _HEADER_TAG[language][state]


def activity_warning(locale: str) -> str:
    return '⚠️ 状态为休眠但有活动' if locale == 'zh' else '⚠️ State is dormant but activity was found'
