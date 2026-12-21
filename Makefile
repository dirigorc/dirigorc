.PHONY: build serve image-dimensions a11y

build: image-dimensions
	bundle exec jekyll build

serve: image-dimensions
	bundle exec jekyll serve --livereload

image-dimensions: schedule
	ruby scripts/generate_image_dimensions.rb

.PHONY: schedule
schedule:
	ruby scripts/calendar.rb

a11y: schedule
	bundle exec jekyll build
	node scripts/check_a11y.mjs --no-build
