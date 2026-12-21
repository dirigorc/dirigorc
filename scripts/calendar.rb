# frozen_string_literal: true

require "date"
require "yaml"
require "json"

# The published calendar uses local New England time. Work in calendar days,
# not seconds from build time, so a DST change cannot repeat or drop a date.
module Calendar
  module_function

  def times(day, label)
    match = /\A(\d{1,2}:\d{2})\s*(AM|PM)?(?:\s*[-–]\s*(\d{1,2}:\d{2})\s*(AM|PM))?\z/i.match(label.to_s.strip)
    return [day.iso8601] unless match && (match[2] || match[4])

    [[match[1], match[2] || match[4]], [match[3], match[4]]].filter_map do |clock, period|
      next unless clock
      t = DateTime.strptime("#{clock} #{period}", "%I:%M %p")
      Time.local(day.year, day.month, day.day, t.hour, t.minute).strftime("%FT%T%:z")
    end
  end

  def occurrences(event, today)
    first = Date.iso8601(event.fetch("date").to_s)
    last = event["recurrence"] && event["end_date"] ? Date.iso8601(event["end_date"].to_s) : first
    # A one-off meeting spot can replace a skipped date on the weekly series.
    if event["type"] == "Group run" && Array(event["tags"]).include?("Saturday Long Run") && !event.key?("series_path")
      event = event.merge("series_path" => "/group-runs/saturday-long-run/")
    end
    skips = Array(event["skip_dates"]).map(&:to_s)
    first.step([last, today + 370].min, 7).filter_map do |day|
      next if day < today || skips.include?(day.to_s)
      start_at, end_at = times(day, event["time"])
      event.merge("day" => day.to_s, "start_at" => start_at, "end_at" => end_at).compact
    end
  end
end

if $PROGRAM_NAME == __FILE__
  ENV["TZ"] = "America/New_York"
  today = Date.today
  events = Dir["_events/*.md"].sort.flat_map do |path|
    event = YAML.safe_load(File.read(path).split(/^---\s*$/, 3).fetch(1), permitted_classes: [Date])
    next [] if event["published"] == false
    Calendar.occurrences(event, today)
  end.sort_by { |event| event["start_at"] }
  File.write("_data/schedule.json", JSON.pretty_generate(events) + "\n")
end
