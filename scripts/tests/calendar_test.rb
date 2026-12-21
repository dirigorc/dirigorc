require_relative "../calendar"
ENV["TZ"] = "America/New_York"
day = Date.new(2026, 7, 18)
raise unless Calendar.times(day, "8:00-10:00 AM") == %w[2026-07-18T08:00:00-04:00 2026-07-18T10:00:00-04:00]
raise unless Calendar.times(day, "Evening") == [day.to_s]
raise unless Calendar.occurrences({"date"=>day}, day + 1).empty?
event = YAML.safe_load(File.read("_events/2026-07-18-payson-park-long-run.md").split("---")[1], permitted_classes: [Date])
last = Date.new(2026, 12, 26)
raise unless Calendar.occurrences(event, last - 7).map { |e| e["start_at"] } == ["2026-12-26T08:00:00-05:00"]
raise unless Calendar.occurrences(event, last + 1).empty?
replacement = YAML.safe_load(File.read("_events/2026-12-19-leon-gorman-park-long-run.md").split("---")[1], permitted_classes: [Date])
raise unless Calendar.occurrences(replacement, last - 7).first.fetch("series_path") == "/group-runs/saturday-long-run/"
raise unless Calendar.occurrences(replacement.merge("series_path" => "/other/"), last - 7).first.fetch("series_path") == "/other/"
raise if Calendar.occurrences(replacement.merge("tags" => []), last - 7).first.key?("series_path")
