# 취향 통계 서버: Lambda 함수 URL 하나, DynamoDB 표 하나, 하루 한 번의 예약 호출.
# 문구 서버(../infra)와 상태를 따로 둔다. 여기서 apply 하거나 destroy 해도 문구 서버는 바뀌지 않는다.

terraform {
  required_version = ">= 1.6"
  required_providers {
    aws     = { source = "hashicorp/aws", version = "~> 6.0" }
    archive = { source = "hashicorp/archive", version = "~> 2.0" }
  }
}

variable "aws_profile" {
  type        = string
  description = "배포할 AWS 계정의 프로필 이름"
}

variable "region" {
  type    = string
  default = "ap-northeast-2"
}

provider "aws" {
  profile = var.aws_profile
  region  = var.region
  default_tags {
    tags = { Service = "zeta-taste", Repository = "freeftr/zeta-taste" }
  }
}

locals {
  name = "zeta-taste-stats"
}

# 프로필, 집계, 하루 요청 수를 한 표에 둔다. 항목의 종류는 src/stats-dynamo.js 맨 위에 적혀 있다.
# expiresAt 은 하루 요청 수 항목에만 붙는다. 프로필은 예약 호출이 집계에서 빼면서 지운다.
resource "aws_dynamodb_table" "stats" {
  name         = local.name
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"
  range_key    = "sk"

  attribute {
    name = "pk"
    type = "S"
  }

  attribute {
    name = "sk"
    type = "S"
  }

  ttl {
    attribute_name = "expiresAt"
    enabled        = true
  }
}

resource "aws_iam_role" "lambda" {
  name = local.name
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "lambda" {
  role = aws_iam_role.lambda.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:Query", "dynamodb:Scan"]
        Resource = aws_dynamodb_table.stats.arn
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.lambda.arn}:*"
      },
    ]
  })
}

resource "aws_cloudwatch_log_group" "lambda" {
  name              = "/aws/lambda/${local.name}"
  retention_in_days = 7
}

# npm run bundle 로 만든 dist 폴더를 묶는다. 문구 서버와 같은 묶음을 쓰고 진입점만 다르다.
data "archive_file" "lambda" {
  type        = "zip"
  source_dir  = "${path.module}/../dist"
  output_path = "${path.module}/../build/stats.zip"
}

resource "aws_lambda_function" "stats" {
  function_name    = local.name
  role             = aws_iam_role.lambda.arn
  runtime          = "nodejs22.x"
  handler          = "src/stats-dynamo.handler"
  filename         = data.archive_file.lambda.output_path
  source_code_hash = data.archive_file.lambda.output_base64sha256
  timeout          = 15
  memory_size      = 256
  # 동시에 도는 함수 수를 묶어 갑자기 몰리는 요청이 비용으로 번지지 않게 한다.
  reserved_concurrent_executions = 2

  environment {
    variables = {
      TABLE_NAME = aws_dynamodb_table.stats.name
    }
  }

  depends_on = [aws_cloudwatch_log_group.lambda]
}

# 확장은 서비스 워커에서 부르고 호스트 권한이 있어 CORS 가 필요 없다.
resource "aws_lambda_function_url" "stats" {
  function_name      = aws_lambda_function.stats.function_name
  authorization_type = "NONE"
}

# 공개 함수 URL 은 두 권한이 모두 있어야 열린다.
resource "aws_lambda_permission" "url" {
  statement_id           = "public-function-url"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.stats.function_name
  principal              = "*"
  function_url_auth_type = "NONE"
}

resource "aws_lambda_permission" "invoke_via_url" {
  statement_id             = "invoke-via-function-url"
  action                   = "lambda:InvokeFunction"
  function_name            = aws_lambda_function.stats.function_name
  principal                = "*"
  invoked_via_function_url = true
}

# 하루에 한 번, 오래 갱신이 없는 설치의 프로필을 지우고 집계에서 뺀다.
resource "aws_cloudwatch_event_rule" "sweep" {
  name                = "${local.name}-sweep"
  schedule_expression = "rate(1 day)"
}

resource "aws_cloudwatch_event_target" "sweep" {
  rule = aws_cloudwatch_event_rule.sweep.name
  arn  = aws_lambda_function.stats.arn
}

resource "aws_lambda_permission" "sweep" {
  statement_id  = "daily-sweep"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.stats.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.sweep.arn
}

output "url" {
  value       = aws_lambda_function_url.stats.function_url
  description = "확장 src/core/stats.js 의 STATS_SERVER_URL 에 넣을 주소"
}
