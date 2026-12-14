from typing import NotRequired, TypedDict


class HoloGraphMessage(TypedDict):
    """JSON-serializable message entry stored inside LangGraph checkpoint state."""

    role: str
    content: str


class HoloGraphState(TypedDict):
    """
    Phase L1/L2 primitive-only LangGraph state so checkpoints serialize strictly
    with zero pickle fallback or custom class deserialization.
    """

    session_id: str
    turn_id: str
    persona_id: str
    user_text: str
    system_prompt: str
    default_emotion: str
    temperature: float
    max_history_messages: int
    history: list[HoloGraphMessage]
    active_provider: str
    active_model: str
    emotion: str
    intensity: float
    reply_text: str
    was_interrupted: bool
    turn_count: NotRequired[int]

    # Phase L2 primitive tool & HITL approval state
    pending_tool_calls: list[dict[str, object]]
    pending_approval: dict[str, object] | None
    tool_results: list[dict[str, object]]
    approval_decision: str | None
    tool_iteration: int
