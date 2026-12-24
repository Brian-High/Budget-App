"""Shared layout helpers so Plotly and Matplotlib charts use horizontal space well."""

from __future__ import annotations


def money_label(value: float, *, suffix: str = "") -> str:
    return f"${value:,.0f}{suffix}"


def compact_money(value: float) -> str:
    sign = "−" if value < 0 else ""
    amount = abs(float(value) or 0.0)
    if amount >= 1000:
        thousands = amount / 1000
        rounded = round(thousands * 10) / 10
        text = str(int(rounded)) if float(rounded).is_integer() else f"{rounded:.1f}"
        return f"{sign}${text}k"
    return f"{sign}${amount:.0f}"


def horizontal_bar_range(max_amount: float) -> list[float]:
    return [0.0, max(float(max_amount) or 0.0, 1.0) * 1.03]


def amount_axis_ticks(categories: list[str], amounts: list[float], *, suffix: str = "") -> dict:
    return {
        "tickmode": "array",
        "tickvals": list(categories),
        "ticktext": [money_label(amount, suffix=suffix) for amount in amounts],
        "automargin": True,
        "ticks": "",
        "showgrid": False,
        "zeroline": False,
        "tickfont": {"size": 11},
    }


def estimate_label_width(text: str, font_size: int = 12) -> float:
    return len(str(text)) * font_size * 0.58 + 8


def place_category_label(
    category: str,
    amount: float,
    x_max: float,
    plot_width: float,
    *,
    font_size: int = 12,
    xref: str = "x",
    yref: str = "y",
) -> dict:
    axis_max = max(float(x_max) or 0.0, 1.0)
    width = max(float(plot_width) or 0.0, 80.0)
    value = float(amount) or 0.0
    bar_px = (value / axis_max) * width
    label_px = estimate_label_width(category, font_size)
    gap = 8
    fits_outside = bar_px + gap + label_px <= width - 2
    fits_inside = bar_px >= label_px + 14

    if fits_outside:
        return {
            "name": "category-label",
            "xref": xref,
            "yref": yref,
            "x": value,
            "y": category,
            "text": category,
            "showarrow": False,
            "xanchor": "left",
            "yanchor": "middle",
            "xshift": gap,
            "font": {"size": font_size, "color": "#e7ecf3"},
            "captureevents": False,
        }

    if fits_inside:
        return {
            "name": "category-label",
            "xref": xref,
            "yref": yref,
            "x": value,
            "y": category,
            "text": category,
            "showarrow": False,
            "xanchor": "right",
            "yanchor": "middle",
            "xshift": -8,
            "font": {"size": font_size, "color": "#ffffff"},
            "bgcolor": "rgba(12, 15, 20, 0.62)",
            "borderpad": 3,
            "captureevents": False,
        }

    return {
        "name": "category-label",
        "xref": xref,
        "yref": yref,
        "x": axis_max,
        "y": category,
        "text": category,
        "showarrow": False,
        "xanchor": "right",
        "yanchor": "middle",
        "xshift": -4,
        "font": {"size": font_size, "color": "#e7ecf3"},
        "bgcolor": "rgba(12, 15, 20, 0.72)",
        "borderpad": 3,
        "captureevents": False,
    }


def category_label_annotations(
    categories: list[str],
    amounts: list[float],
    *,
    x_max: float | None = None,
    plot_width: float = 560,
    font_size: int = 12,
    xref: str = "x",
    yref: str = "y",
) -> list[dict]:
    axis_max = x_max if x_max is not None else horizontal_bar_range(max(amounts or [0.0]))[1]
    return [
        place_category_label(
            category,
            amounts[index],
            axis_max,
            plot_width,
            font_size=font_size,
            xref=xref,
            yref=yref,
        )
        for index, category in enumerate(categories)
    ]


def matplotlib_category_label(
    ax,
    category: str,
    amount: float,
    y: float,
    x_max: float,
    *,
    dark: bool = False,
) -> None:
    """Place a category name to the right of a bar, or inside a long bar."""
    fig = ax.figure
    plot_width = max(fig.get_figwidth() * fig.dpi * 0.82, 80.0)
    spec = place_category_label(category, amount, x_max, plot_width, font_size=10)
    inside = spec["xanchor"] == "right" and abs(float(spec["x"]) - float(amount)) < 1e-9
    color = "#ffffff" if inside else ("#e7ecf3" if dark else "#334155")
    ax.annotate(
        category,
        xy=(amount if spec["xanchor"] != "right" or inside else x_max, y),
        xytext=(spec["xshift"], 0),
        textcoords="offset points",
        va="center",
        ha=spec["xanchor"],
        fontsize=9,
        color=color,
        clip_on=True,
        zorder=4,
        bbox=(
            {
                "boxstyle": "round,pad=0.15",
                "facecolor": (0.05, 0.06, 0.08, 0.62) if dark else (1, 1, 1, 0.72),
                "edgecolor": "none",
            }
            if inside
            else None
        ),
    )
