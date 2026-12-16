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

    # Phase L3.1 context-aware tool scoping observability
    selected_tools: NotRequired[list[str]]

    # Phase L3.2 deterministic dispatch, loop prevention & clarification state
    force_final_response: NotRequired[bool]
    call_history_signatures: NotRequired[list[str]]
    failed_signatures: NotRequired[list[str]]
    failure_count: NotRequired[int]
    pending_clarification: NotRequired[dict[str, object] | None]
    clarification_context: NotRequired[dict[str, object] | None]
    final_response_reason: NotRequired[str | None]

    # Phase L3.4 task progress & completion observability
    task_progress: NotRequired[dict[str, object]]
