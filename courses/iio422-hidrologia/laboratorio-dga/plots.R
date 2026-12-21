# The browser provides columns aligned on the same daily calendar, with gaps as NaN.
course.plot <- function(mode, first, values, ids, month = 4L, solid = 1) {
  dates <- as.Date(first) + seq_len(length(values) / length(ids)) - 1
  x <- matrix(values, ncol = length(ids))
  colnames(x) <- ids
  x[!is.finite(x)] <- NA_real_
  if (!any(complete.cases(x))) stop("No hay observaciones simultáneas en estas fechas.")
  par(family = "sans", fg = "#52687a", col.axis = "#294153", col.lab = "#294153",
      col.main = "#133549", las = 1)
  if (mode == "original") {
    # Keep the original calendar. Missing values are never interpolated.
    hydroTSM::plot_pq(zoo::zoo(x[, "p"], dates), zoo::zoo(x[, "q"], dates),
                      ptype = "original", na.fill = "remove", main = "Precipitación y caudal diarios",
                      xlab = "", ylab = c("P [mm]", "Q [m³/s]"), p.col = "#4386d6",
                      q.col = "#00786e", q.cex = 0.2, labels.p.dy = 0)
    return(sum(complete.cases(x)))
  }

  # Require every calendar day of a month for all selected series. This avoids
  # treating a partial rainfall total as a full month or an empty month as zero.
  key <- format(dates, "%Y-%m")
  starts <- as.Date(paste0(unique(key), "-01"))
  days <- diff(c(starts, seq(tail(starts, 1), by = "month", length.out = 2)[2]))
  valid <- as.numeric(rowsum(+complete.cases(x), key)) == as.numeric(days)
  counts <- tabulate(as.integer(format(starts[valid], "%m")), nbins = 12)
  if (any(counts == 0)) stop("Faltan meses completos en común. Amplía el período o cambia la selección.")
  # hydroTSM rotates the groups from the first observed month, which may
  # differ from January for a user-selected interval.
  rotation <- function(start) {
    (month - as.integer(format(start, "%m"))) %% 12 + 1L
  } # rotation
  if (mode == "monthly") {
    # plot_pq computes monthly totals, means, medians and quartiles internally.
    keep <- valid[match(key, unique(key))]
    p <- zoo::zoo(x[keep, "p"], dates[keep])
    q <- zoo::zoo(x[keep, "q"], dates[keep])
    hydroTSM::plot_pq(p, q, ptype = "monthly", start.month = rotation(dates[keep][1]), labels = FALSE,
                      main = "Régimen mensual", ylab = c("P [mm]", "Q [m³/s]"),
                      p.col = "#82c6ee", q.col = "#00786e", labels.p.dy = 0)
  } else {
    # Classify precipitation on the daily calendar. Compensate for the
    # single year divisor used internally by climograph when months are missing.
    x[!valid[match(key, unique(key))], ] <- NA_real_
    groups <- format(dates, "%m")
    nyears <- hydroTSM::yip(from = dates[1], to = tail(dates, 1), out.type = "nmbr")
    normals <- rowsum(x[, "pcp"], groups, na.rm = TRUE) / counts
    x[, "pcp"] <- x[, "pcp"] * nyears / counts[as.integer(groups)]
    inputs <- list()
    for (id in ids) inputs[[id]] <- zoo::zoo(x[, id], dates)
    do.call(hydroTSM::climograph, c(inputs, list(
      start.month = rotation(dates[1]), pcp.solid.thr = solid, pcp.solid.col = "#235898",
      main = "Climograma mensual", pcp.label = "Precipitación [mm]",
      tmean.label = "Temperatura [°C]", pcp.col = "#a3d8f2", tmean.col = "#ae481c",
      tmn.col = "#215aa9", tmx.col = "#c12f50", plot.pcp.probs = FALSE,
      plot.temp.probs = FALSE, pcp.ylim = c(0, max(2, 1.2 * max(normals[, 1]))),
      tmean.labels = FALSE, tmn.labels = FALSE, tmx.labels = FALSE)))
  }
  counts
} # course.plot
